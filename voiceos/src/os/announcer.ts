import { createLogger } from '../log.js';
import type { Announcement, AnnouncePriority } from '../shared/os-protocol.js';
import { evictOldest } from './bounded.js';
import { type CancelTimer, type Clock, SYSTEM_CLOCK } from './clock.js';
import type { WorkspaceSession } from './session/session.js';
import type { OmnioRelay } from './voice/omnio-relay.js';

const log = createLogger('os');

/** A low announcement that found no quiet moment in this long is no longer worth saying. */
export const LOW_MAX_WAIT_MS = 30_000;
/** Normal and urgent news is stale after this: a reconnect never replays old news as if it were new. */
export const MAX_WAIT_MS = 5 * 60_000;
/** How often a waiting announcement checks for a quiet moment. */
export const RETRY_MS = 400;
const MAX_QUEUED = 20;
const MAX_SEEN = 500;

const RANK: Record<AnnouncePriority, number> = { urgent: 0, normal: 1, low: 2 };

/** A line of the session the person is talking with: said in full, as it was written. */
export interface SessionLineNews extends Announcement {
	line: {
		/** A newer line of the same turn replaces one still waiting */
		turn: string;
		text: string;
		/** A "yes" said next is for it, so it replaces what other news offered to open */
		isAsking: boolean;
		/** Answered on screen before it could be said */
		isStale?: () => boolean;
	};
}

export type News = Announcement | SessionLineNews;

const lineOf = (news: News): SessionLineNews['line'] | null => ('line' in news ? news.line : null);

interface Queued {
	announcement: News;
	at: number;
}

const maxWaitOf = (priority: AnnouncePriority): number =>
	priority === 'low' ? LOW_MAX_WAIT_MS : MAX_WAIT_MS;

/** `dropped`: the queue is full of news at least as important, so this one will never be said. */
export type AddResult = 'queued' | 'duplicate' | 'dropped';

/**
 * Announcements waiting for a quiet moment, per session. Urgent ones go first, then arrival order; one that
 * waited past its priority's limit is dropped; an id seen before is ignored, queued or already said.
 */
export class AnnouncementQueue {
	private items: Queued[] = [];
	private readonly seen = new Set<string>();

	get size(): number {
		return this.items.length;
	}

	/** `evicted` is a queued one pushed out to make room for this one. */
	add(announcement: News, now: number): { result: AddResult; evicted: News | null } {
		if (this.seen.has(announcement.id)) {
			return { result: 'duplicate', evicted: null };
		}

		this.seen.add(announcement.id);
		evictOldest(this.seen, MAX_SEEN);

		const turn = lineOf(announcement)?.turn;

		if (turn) {
			this.items = this.items.filter((q) => lineOf(q.announcement)?.turn !== turn);
		}

		this.items.push({ announcement, at: now });
		// Stable sort: same priority keeps arrival order
		this.items.sort((a, b) => RANK[a.announcement.priority] - RANK[b.announcement.priority]);

		// A flood keeps the most important: the last one is the least urgent and the newest of its rank
		const last = this.items.length > MAX_QUEUED ? this.items.pop() : undefined;

		if (!last) {
			return { result: 'queued', evicted: null };
		}

		// Never said, so a resend once the queue drains is welcome
		this.seen.delete(last.announcement.id);

		return last.announcement === announcement
			? { result: 'dropped', evicted: null }
			: { result: 'queued', evicted: last.announcement };
	}

	/** The next one to say, without taking it. */
	peek(): News | null {
		return this.items[0]?.announcement ?? null;
	}

	/** Takes the next one to say; drop expired ones first, so none disappears unlogged. */
	next(): News | null {
		return this.items.shift()?.announcement ?? null;
	}

	clear(): void {
		this.items = [];
	}

	dropExpired(now: number): Announcement[] {
		const expired = this.items.filter(
			(q) =>
				now - q.at > maxWaitOf(q.announcement.priority) ||
				lineOf(q.announcement)?.isStale?.() === true,
		);

		this.items = this.items.filter((q) => !expired.includes(q));

		// Never said: a resend once things are quiet is welcome
		for (const { announcement } of expired) {
			this.seen.delete(announcement.id);
		}

		return expired.map((q) => q.announcement);
	}
}

/** The voice line: whether anyone is talking on it, and how news is said aloud while it is on. */
export type AnnouncerVoice = Pick<OmnioRelay, 'isOn' | 'isBusy' | 'announce' | 'sayLine'>;

interface AnnouncerOptions {
	session: WorkspaceSession;
	voice: AnnouncerVoice;
	/** A turn is between "heard" and "answered" (the observer knows) */
	isTurning: () => boolean;
	clock?: Clock;
}

/**
 * Delivers queued announcements one at a time, only when the session is quiet. Delivery is a session command,
 * so it never lands between the steps of a click or a turn's dispatch.
 */
export class Announcer {
	private readonly queue = new AnnouncementQueue();
	private readonly clock: Clock;
	private cancelRetry: CancelTimer | null = null;
	private isDelivering = false;
	private isStopped = false;

	constructor(private readonly options: AnnouncerOptions) {
		this.clock = options.clock ?? SYSTEM_CLOCK;
	}

	/** How many wait to be said. */
	get waiting(): number {
		return this.queue.size;
	}

	announce(announcement: News): AddResult {
		const { id, priority } = announcement;
		const { result, evicted } = this.queue.add(announcement, this.clock.now());

		log.info('announcement received', { news: id, priority, result });

		if (evicted) {
			log.info('announcement dropped: queue full', { news: evicted.id });
		}

		if (result === 'queued') {
			void this.pump();
		}

		return result;
	}

	/** Says the next one if the session is quiet; otherwise checks again shortly. */
	async pump(): Promise<void> {
		if (this.isDelivering || this.isStopped) {
			return;
		}

		this.isDelivering = true;

		try {
			await this.deliverOne();
		} catch (error) {
			log.error('announcement not delivered', { error: String(error) });
		} finally {
			this.isDelivering = false;
		}

		this.schedule();
	}

	/** For good: the session is forgotten, so nothing queued will ever be said. */
	stop(): void {
		this.isStopped = true;
		this.queue.clear();
		this.cancelRetry?.();
		this.cancelRetry = null;
	}

	/**
	 * Held while nobody is there to see it (or the browser has not said hello yet), while a turn runs, while
	 * anyone talks on the voice line, while the person dictates, and, unless urgent, while a confirmation
	 * waits for its answer.
	 */
	private isHeld({ priority }: Announcement): boolean {
		const { session, voice, isTurning } = this.options;

		return (
			!session.isReady ||
			isTurning() ||
			voice.isBusy ||
			session.isDictating ||
			(priority !== 'urgent' && session.state.pending !== null)
		);
	}

	private dropExpired(): void {
		for (const { id } of this.queue.dropExpired(this.clock.now())) {
			log.info('announcement dropped: waited too long, or answered', { news: id });
		}
	}

	/** The next one, when now is a quiet moment. */
	private takeNext(): News | null {
		this.dropExpired();
		const next = this.queue.peek();

		return this.isStopped || !next || this.isHeld(next) ? null : this.queue.next();
	}

	private async deliverOne(): Promise<void> {
		this.dropExpired();
		const waiting = this.queue.peek();

		if (!waiting || this.isHeld(waiting)) {
			return;
		}

		const { session } = this.options;

		await session.perform({
			type: 'show_announcement',
			// Asked again: something may have started while earlier work in the queue ran
			take: () => {
				const next = this.takeNext();
				const line = next && this.lineInPlay(next);

				// On screen already, so no toast; only a question makes what other news offered to open go
				if (next && line && !line.isAsking) {
					this.say(next);

					return null;
				}

				return next;
			},
			shown: (news) => this.say(news),
		});
	}

	/** Its card may have gone while it waited: then it is news like any other. */
	private lineInPlay(news: News): SessionLineNews['line'] | null {
		return news.open && this.options.session.isShowing(news.open) ? lineOf(news) : null;
	}

	/** The screen has it either way; it is said aloud only while voice is on. */
	private say(news: News): void {
		const { voice } = this.options;
		const line = this.lineInPlay(news);

		if (voice.isOn) {
			if (line) {
				voice.sayLine(line.text);
			} else {
				voice.announce(news.text);
			}
		}

		log.info('announcement delivered', { news: news.id, priority: news.priority });
	}

	private schedule(): void {
		if (this.cancelRetry || this.isStopped || !this.queue.size) {
			return;
		}

		this.cancelRetry = this.clock.after(RETRY_MS, () => {
			this.cancelRetry = null;
			void this.pump();
		});
	}
}
