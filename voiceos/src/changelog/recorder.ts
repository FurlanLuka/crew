import { randomUUID } from 'node:crypto';
import type { CrewRunner } from '../crew/adapter.js';
import { createLogger } from '../log.js';
import type { RawMessage } from '../sessions/events.js';
import { baseRef, hasChangelog } from '../shared/machine-ref.js';
import { GONE_CODE } from './crew-codes.js';
import type { ChangelogEvent, SessionEvent } from './events.js';
import { createSessionReader } from './read-events.js';
import { buildReminder, parseBrief, type Brief } from './reminder.js';

const log = createLogger('changelog');

// What a session does comes in bursts; its words, its marks and a turn's end go at once
const ITEMS_WAIT_MS = 2_000;
const CREW_TIMEOUT_MS = 30_000;
// A session waits for its brief before it starts
const BRIEF_TIMEOUT_MS = 5_000;
const MAX_HELD_EVENTS = 2_000;
const DEFAULT_RETRY_MS = [1_000, 5_000, 30_000, 120_000, 300_000];

interface Batch {
	batch: string;
	events: ChangelogEvent[];
}

interface SessionRecord {
	read: (message: RawMessage) => SessionEvent[];
	// Null until Claude Code names it: words can come before that
	conversation: string | null;
	held: ChangelogEvent[];
	// Sent again as it was until crew takes it: its id is what makes a resend harmless
	batch: Batch | null;
	sending: Promise<void> | null;
	timer: ReturnType<typeof setTimeout> | null;
	failures: number;
	brief: Brief | null;
	// How often it was asked for, and how often a record answered with a newer one
	briefsAsked: number;
	recorded: number;
	hasExited: boolean;
}

export interface ChangelogRecorderOptions {
	run: CrewRunner;
	now?: () => number;
	itemsWaitMs?: number;
	// The waits after each refusal, the last one repeated (tests shorten them)
	retryMs?: number[];
}

const needsConversation = (event: ChangelogEvent): boolean =>
	(event.type === 'you' || event.type === 'item') && event.conversation === undefined;

// Everything ahead of the first words whose conversation has no name yet
const countReady = (held: ChangelogEvent[]): number => {
	const first = held.findIndex(needsConversation);

	return first < 0 ? held.length : first;
};

const isUrgent = (events: ChangelogEvent[]): boolean =>
	events.some((event) => event.type !== 'item');

/**
 * Tells crew what happens in this machine's sessions, in order and without a model. It never holds a
 * session up: what crew does not take now is kept and sent again.
 */
export class ChangelogRecorder {
	private sessions = new Map<string, SessionRecord>();
	private readonly now: () => number;
	private readonly itemsWaitMs: number;
	private readonly retryMs: number[];

	constructor(private readonly options: ChangelogRecorderOptions) {
		this.now = options.now ?? Date.now;
		this.itemsWaitMs = options.itemsWaitMs ?? ITEMS_WAIT_MS;
		this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
	}

	/** The developer's words, as they reached the session: `id` is its message in the conversation. */
	told(ref: string, { id, text }: { id: string; text: string }): void {
		this.add(ref, [{ type: 'you', at: this.at(), text, message: id }]);
	}

	handed(ref: string, task: number): void {
		this.add(ref, [{ type: 'handed', at: this.at(), task }]);
	}

	read(ref: string, message: RawMessage): void {
		if (!hasChangelog(ref)) {
			return;
		}

		const session = this.sessionOf(ref);

		if (message.type === 'system' && message.subtype === 'init') {
			this.follow(ref, session, (message as { session_id?: string }).session_id);
		}

		const events = session.read(message);
		const at = this.at();

		this.add(
			ref,
			events.map((event) => ({ at, ...event })),
		);

		// The next words are in a conversation that has no name yet
		if (events.some((event) => event.type === 'cleared')) {
			session.conversation = null;
		}
	}

	exited(ref: string): void {
		const session = this.sessions.get(ref);

		if (!session || session.hasExited) {
			return;
		}

		session.hasExited = true;
		this.name(session, '');
		this.add(ref, [{ type: 'stopped', at: this.at() }]);
		session.conversation = null;
		session.read = createSessionReader();
	}

	/** What the session is told ahead of the developer's next words; empty until crew has answered. */
	reminderFor(ref: string): string {
		const brief = this.sessions.get(ref)?.brief;

		return brief ? buildReminder(brief) : '';
	}

	async refresh(ref: string): Promise<void> {
		if (!hasChangelog(ref)) {
			return;
		}

		const session = this.sessionOf(ref);

		// Asked for ahead of a start: an earlier run's end must not forget the session now
		session.hasExited = false;
		await this.askBrief(ref, session);
	}

	private async askBrief(ref: string, session: SessionRecord): Promise<void> {
		const asked = ++session.briefsAsked;
		const { recorded } = session;

		try {
			const { code, stdout } = await this.options.run(['changelog', '_brief', ref], {
				timeoutMs: BRIEF_TIMEOUT_MS,
			});

			if (code !== 0 || asked !== session.briefsAsked) {
				return;
			}

			if (!session.sending && recorded === session.recorded) {
				session.brief = parseBrief(stdout) ?? session.brief;

				return;
			}

			// A record crossed it, and either may be the older: asked again once nothing is under way
			void Promise.resolve(session.sending).then(() => {
				// Over by now: asking would bring it back
				if (this.sessions.get(ref) === session && !session.hasExited) {
					return this.askBrief(ref, session);
				}
			});
		} catch (error) {
			log.warn('brief not read', { ref, error: String(error) });
		}
	}

	/** Entries changed under these sessions: a correction, a write-up, a neighbour's new work. */
	refreshWorkstream(ref: string, except?: string): void {
		for (const [other, session] of this.sessions) {
			if (baseRef(other) === baseRef(ref) && other !== except && !session.hasExited) {
				void this.refresh(other);
			}
		}
	}

	/** Everything held, handed over now: the server is about to stop. */
	async flush(): Promise<void> {
		await Promise.all(
			[...this.sessions].map(async ([ref, session]) => {
				this.name(session, session.conversation ?? '');

				do {
					await session.sending;
					await this.send(ref, session);
				} while (session.failures === 0 && (session.batch || countReady(session.held) > 0));
			}),
		);
	}

	private at(): string {
		return new Date(this.now()).toISOString();
	}

	private sessionOf(ref: string): SessionRecord {
		const known = this.sessions.get(ref);

		if (known) {
			return known;
		}

		const session: SessionRecord = {
			read: createSessionReader(),
			conversation: null,
			held: [],
			batch: null,
			sending: null,
			timer: null,
			failures: 0,
			brief: null,
			briefsAsked: 0,
			recorded: 0,
			hasExited: false,
		};

		this.sessions.set(ref, session);

		return session;
	}

	private follow(ref: string, session: SessionRecord, conversation: string | undefined): void {
		if (!conversation) {
			return;
		}

		session.conversation = conversation;
		this.name(session, conversation);
		this.schedule(ref, session, 0);
	}

	private name(session: SessionRecord, conversation: string): void {
		session.held = session.held.map((event) =>
			needsConversation(event) ? { ...event, conversation } : event,
		);
	}

	private add(ref: string, events: ChangelogEvent[]): void {
		if (events.length === 0 || !hasChangelog(ref)) {
			return;
		}

		const session = this.sessionOf(ref);

		if (events.some((event) => event.type !== 'stopped')) {
			session.hasExited = false;
		}

		session.held.push(...events);

		if (session.conversation !== null) {
			this.name(session, session.conversation);
		}

		if (session.held.length > MAX_HELD_EVENTS) {
			const dropped = session.held.length - MAX_HELD_EVENTS;

			session.held.splice(0, dropped);
			log.warn('events dropped: crew takes none', { ref, dropped });
		}

		this.schedule(ref, session, isUrgent(events) ? 0 : this.itemsWaitMs);
	}

	private schedule(ref: string, session: SessionRecord, waitMs: number): void {
		// After a refusal only the retry's own timer sends again
		if (session.failures > 0) {
			return;
		}

		if (waitMs === 0) {
			void this.send(ref, session);

			return;
		}

		session.timer ??= setTimeout(() => {
			session.timer = null;
			void this.send(ref, session);
		}, waitMs);
	}

	// One batch at a time: crew reads a session's events in the order they happened
	private send(ref: string, session: SessionRecord): Promise<void> {
		if (!session.sending && !session.batch && countReady(session.held) === 0) {
			return Promise.resolve();
		}

		session.sending ??= this.sendHeld(ref, session).finally(() => {
			session.sending = null;

			if (session.failures === 0 && countReady(session.held) > 0) {
				// What came meanwhile
				this.schedule(ref, session, isUrgent(session.held) ? 0 : this.itemsWaitMs);
			} else if (session.hasExited && !session.batch && session.held.length === 0) {
				this.sessions.delete(ref);
			}
		});

		return session.sending;
	}

	private async sendHeld(ref: string, session: SessionRecord): Promise<void> {
		if (session.timer) {
			clearTimeout(session.timer);
			session.timer = null;
		}

		const ready = countReady(session.held);

		if (!session.batch && ready > 0) {
			session.batch = { batch: randomUUID(), events: session.held.splice(0, ready) };
		}

		const { batch } = session;

		if (!batch) {
			return;
		}

		const result = await this.options
			.run(['changelog', '_record', ref], {
				stdin: JSON.stringify(batch),
				timeoutMs: CREW_TIMEOUT_MS,
			})
			.catch((error: unknown) => ({ code: 1, stdout: '', stderr: String(error) }));

		if (result.code === 0) {
			session.batch = null;
			session.failures = 0;
			session.recorded++;
			session.brief = parseBrief(result.stdout) ?? session.brief;
			// Kinds only: what was said is nobody's to read in a log
			log.debug('recorded', { ref, events: batch.events.map((event) => event.type) });

			if (batch.events.some((event) => event.type === 'mark' && event.is === 'new')) {
				this.refreshWorkstream(ref, ref);
			}

			return;
		}

		if (result.code === GONE_CODE) {
			log.info('no such workstream: not recorded', { ref, events: batch.events.length });
			session.batch = null;
			session.failures = 0;
			session.held = [];

			return;
		}

		this.retryLater(ref, session, result.stderr);
	}

	private retryLater(ref: string, session: SessionRecord, reason: string): void {
		const waitMs = this.retryMs[Math.min(session.failures, this.retryMs.length - 1)] ?? 0;

		session.failures++;
		log.warn('not recorded, trying again', {
			ref,
			failures: session.failures,
			waitMs,
			reason: reason.trim().split('\n')[0],
		});
		session.timer = setTimeout(() => {
			session.timer = null;
			void this.send(ref, session);
		}, waitMs);
	}
}
