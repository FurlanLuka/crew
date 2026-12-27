import { randomBytes } from 'node:crypto';
import { createLogger } from '../log.js';
import { CLOSE_CODE, type ServerMessage } from '../shared/os-protocol.js';
import { MAX_WAIT_MS, type News, type SessionLineNews } from './announcer.js';
import { type CancelTimer, type Clock, SYSTEM_CLOCK } from './clock.js';
import { closeReasonOf, MAX_SESSIONS } from './limits.js';
import type { LiveSession } from './live-session.js';

const log = createLogger('os');

/** The voice line outlives a dropped browser for this long, then ends: it is billed by the minute. */
export const VOICE_GRACE_MS = 30_000;
/** A session nobody has been connected to for this long is forgotten. */
export const SESSION_IDLE_MS = 30 * 60_000;
/** The page says it is looked at every 20 s: past this without a word, its device was locked or is asleep. */
export const LOOK_KEPT_MS = 45_000;
/** How long a stop waits for the voice lines to hang up. */
const STOP_WAIT_MS = 1_500;

/** The part of a browser's socket the registry needs. */
export interface BrowserSocket {
	send: (data: string) => unknown;
	close: (code?: number, reason?: string) => void;
}

/** Who made a session: a phone, or (null) a browser signed in with the main token. */
export interface SessionOwner {
	phoneId: string | null;
	/** The page's web origin: its socket must come from there. Null for a caller that sent none */
	origin: string | null;
}

interface Entry {
	id: string;
	owner: SessionOwner;
	live: LiveSession;
	/** The newest socket is the only live one */
	socket: BrowserSocket | null;
	leftAt: number;
	/** Counts looks at any tab: the highest is where the person was last */
	lastLook: number;
	/** When the page last said it is on screen; null: it is not, or it is gone */
	onScreenAt: number | null;
	cancelGrace: CancelTimer | null;
	cancelIdle: CancelTimer | null;
}

interface SessionRegistryParams {
	create: (id: string) => LiveSession;
	clock?: Clock;
	maxSessions?: number;
}

/** Every live session of Chat, the socket each is talking to, and the timers that end them. */
export class SessionRegistry {
	private readonly entries = new Map<string, Entry>();
	private readonly create: (id: string) => LiveSession;
	private readonly clock: Clock;
	private readonly maxSessions: number;
	private isStopped = false;
	private looks = 0;

	constructor({ create, clock = SYSTEM_CLOCK, maxSessions = MAX_SESSIONS }: SessionRegistryParams) {
		this.create = create;
		this.clock = clock;
		this.maxSessions = maxSessions;
	}

	get size(): number {
		return this.entries.size;
	}

	/** A new session's id; null when every place is held by a connected tab, or crew is stopping. */
	open(owner: SessionOwner): string | null {
		if (this.isStopped || (this.entries.size >= this.maxSessions && !this.dropLongestGone())) {
			return null;
		}

		const id = randomBytes(16).toString('hex');
		const entry: Entry = {
			id,
			owner,
			live: this.create(id),
			socket: null,
			leftAt: this.clock.now(),
			lastLook: 0,
			onScreenAt: null,
			cancelGrace: null,
			cancelIdle: null,
		};

		this.entries.set(id, entry);
		this.startIdle(entry);
		log.info('session opened', { phone: owner.phoneId, sessions: this.entries.size });

		return id;
	}

	/** The session, when it is this phone's (or the main token's): anyone else is told it does not exist. */
	isOwned(id: string, phoneId: string | null): boolean {
		return this.entries.get(id)?.owner.phoneId === phoneId;
	}

	mayConnect(id: string, { phoneId, origin }: SessionOwner): boolean {
		const owner = this.entries.get(id)?.owner;

		return owner?.phoneId === phoneId && (owner.origin === null || owner.origin === origin);
	}

	/** The live session this socket speaks for; null once it was replaced or its session is gone. */
	current(id: string, socket: BrowserSocket): LiveSession | null {
		const entry = this.entries.get(id);

		return entry?.socket === socket ? entry.live : null;
	}

	/** A browser connected: an older socket of the same session is closed, the end timers stop. */
	connect(id: string, socket: BrowserSocket): boolean {
		const entry = this.entries.get(id);

		if (!entry) {
			return false;
		}

		const older = entry.socket;

		this.clearTimers(entry);
		entry.socket = socket;
		entry.live.attach((message: ServerMessage) => socket.send(JSON.stringify(message)));
		older?.close(CLOSE_CODE.REPLACED, 'replaced by a newer connection');
		log.info('browser connected', { phone: entry.owner.phoneId });

		return true;
	}

	/** The person looked at this tab: news goes there. */
	looked(id: string): void {
		const entry = this.entries.get(id);

		if (entry) {
			entry.lastLook = ++this.looks;
		}
	}

	/** The page is on its device's screen, or no longer is: what decides whether a phone is notified. */
	onScreen(id: string, isOn: boolean): void {
		const entry = this.entries.get(id);

		if (entry) {
			entry.onScreenAt = isOn ? this.clock.now() : null;
		}
	}

	/** When a page of this phone (of anybody, with none named) last said it is on screen; null: none is. */
	lastOnScreen(phoneId?: string): number | null {
		const since = this.clock.now() - LOOK_KEPT_MS;
		const looks = [...this.entries.values()]
			.filter(({ owner, socket }) => socket && (!phoneId || owner.phoneId === phoneId))
			.flatMap(({ onScreenAt }) => (onScreenAt !== null && onScreenAt > since ? [onScreenAt] : []));

		return looks.length > 0 ? Math.max(...looks) : null;
	}

	/** The browser went away: voice gets a grace period to come back, the session an idle one. */
	disconnect(id: string, socket: BrowserSocket): void {
		const entry = this.entries.get(id);

		if (!entry || entry.socket !== socket) {
			return;
		}

		entry.socket = null;
		entry.onScreenAt = null;
		entry.leftAt = this.clock.now();
		entry.live.detach();
		// Voice still connecting is stopped too: a line that opens after the tab is gone bills for nobody.
		entry.cancelGrace = this.clock.after(VOICE_GRACE_MS, () =>
			entry.live.relay.stop('browser gone'),
		);
		this.startIdle(entry);
		log.info('browser disconnected', { phone: entry.owner.phoneId });
	}

	/** Ended on purpose: the browser is told why and does not come back. */
	end(id: string, message: string): void {
		const socket = this.entries.get(id)?.socket;

		// Forgotten first: the close below then finds no session, so it is not a browser that left.
		this.forget(id, message);
		socket?.close(CLOSE_CODE.ENDED, closeReasonOf(message));
	}

	/** Ends the sessions of phones that were removed, voice included, whether or not one is connected. */
	endRevoked(hasPhone: (phoneId: string) => boolean): void {
		for (const { id, owner } of [...this.entries.values()]) {
			if (owner.phoneId && !hasPhone(owner.phoneId)) {
				this.end(id, 'This phone was removed from crew.');
			}
		}
	}

	/** Somebody would see news now, or on coming back to the tab before it is stale. */
	get canAnnounce(): boolean {
		return this.newsTarget() !== null;
	}

	/** To the tab the person looked at last: one place, never every open one. */
	announce(news: News): boolean {
		const target = this.newsTarget();

		return target !== null && target.live.announcer.announce(news) !== 'dropped';
	}

	/** A session's own line, to the tab where the person is talking with it; false when there is none. */
	sayLine(news: SessionLineNews): boolean {
		const [target] = [...this.entries.values()]
			.filter(({ socket, live }) => socket !== null && live.isTalkingWith(news))
			.sort((a, b) => b.lastLook - a.lastLook);

		return target !== undefined && target.live.announcer.announce(news) !== 'dropped';
	}

	/** Every session ends; resolves once their voice lines hung up, or after a moment without an answer. */
	async stop(): Promise<void> {
		// A page reconnects at once: a session made now would open a line nobody closes
		this.isStopped = true;
		const relays = [...this.entries.values()].map((entry) => entry.live.relay);

		for (const id of [...this.entries.keys()]) {
			this.forget(id, 'crew is stopping');
		}

		await Promise.race([
			Promise.all(relays.map((relay) => relay.whenEnded())),
			Bun.sleep(STOP_WAIT_MS),
		]);
	}

	private newsTarget(): Entry | null {
		const now = this.clock.now();
		const reachable = [...this.entries.values()].filter(
			(entry) => entry.socket || (entry.lastLook > 0 && now - entry.leftAt < MAX_WAIT_MS),
		);
		const open = reachable.filter((entry) => entry.socket);

		return (open.length > 0 ? open : reachable).sort((a, b) => b.lastLook - a.lastLook)[0] ?? null;
	}

	private startIdle(entry: Entry): void {
		entry.cancelIdle = this.clock.after(SESSION_IDLE_MS, () => this.forget(entry.id, 'idle'));
	}

	/** False when every session has a browser on it. */
	private dropLongestGone(): boolean {
		const [gone] = [...this.entries.values()]
			.filter((entry) => !entry.socket)
			.sort((a, b) => a.leftAt - b.leftAt);

		if (!gone) {
			return false;
		}

		this.forget(gone.id, 'room for a new one');

		return true;
	}

	private forget(id: string, reason: string): void {
		const entry = this.entries.get(id);

		if (!entry) {
			return;
		}

		this.clearTimers(entry);
		this.entries.delete(id);
		entry.live.dispose(reason);
		log.info('session forgotten', { reason, sessions: this.entries.size });
	}

	private clearTimers(entry: Entry): void {
		entry.cancelGrace?.();
		entry.cancelIdle?.();
		entry.cancelGrace = null;
		entry.cancelIdle = null;
	}
}
