// Chat's server side, put together: its sessions, the AI providers they ask (each key
// read per call, so one set while crew runs is used from the next), and the news they are sent.
import type { Keys } from '../config.js';
import { KEY_NAMES } from '../config.js';
import { canTalk } from '../shared/voice-keys.js';
import type { News, SessionLineNews } from './announcer.js';
import type { Clock } from './clock.js';
import { type LimitKind, LIMITS } from './limits.js';
import { createLiveSession } from './live-session.js';
import { createHaiku, type HaikuClient } from './providers/haiku.js';
import { createJev, type JevClient } from './providers/jev.js';
import { RateLimiter } from './rate-limit.js';
import { SessionRegistry, type SessionOwner } from './registry.js';
import { createSocketHandler, type OsSocketHandler } from './socket.js';
import type { OmnioTransport } from './voice/omnio-socket.js';

export type OpenRefusal = 'RATE_LIMITED' | 'FULL';

export interface OsConfig {
	/** The voice keys not set: without them the tab works by click and by hand (shared/voice-keys.ts) */
	missing: (keyof Keys)[];
	/** The page may send words without a microphone (VOICEOS_DEBUG_SPEECH=1: tests, demos) */
	canSimulate?: true;
}

export interface Os {
	readConfig: () => OsConfig;
	openSession: (
		owner: SessionOwner,
	) => { ok: true; sessionId: string } | { ok: false; reason: OpenRefusal };
	hasSession: (sessionId: string, phoneId: string | null) => boolean;
	mayConnect: (sessionId: string, owner: SessionOwner) => boolean;
	socket: OsSocketHandler;
	/** When a page of this phone (of anybody, with none named) last said it is on screen; null: none is */
	lastOnScreen: (phoneId?: string) => number | null;
	endRevoked: (hasPhone: (phoneId: string) => boolean) => void;
	/** News would reach a tab: asked before any wording is paid for */
	canAnnounce: () => boolean;
	announce: (news: News) => boolean;
	/** A session's own line, said in full where the person is talking with it; false when nobody is */
	sayLine: (news: SessionLineNews) => boolean;
	stop: () => Promise<void>;
}

/** What answers in the providers' place: tests and demos script these. */
export interface OsProviders {
	jev?: JevClient;
	haiku?: HaikuClient;
	transport?: OmnioTransport;
}

interface CreateOsParams {
	readKeys: () => Keys;
	saveNote: (note: string) => void;
	canSimulate?: boolean;
	providers?: OsProviders;
	clock?: Clock;
}

export const createOs = ({
	readKeys,
	saveNote,
	canSimulate = false,
	providers = {},
	clock,
}: CreateOsParams): Os => {
	const jev = providers.jev ?? createJev({ readKey: () => readKeys().jev });
	const haiku = providers.haiku ?? createHaiku({ readKey: () => readKeys().anthropic });
	const limiter = new RateLimiter<LimitKind>({
		rules: LIMITS,
		...(clock ? { now: clock.now } : {}),
	});

	const listMissing = (): (keyof Keys)[] => {
		const keys = readKeys();

		return KEY_NAMES.filter((name) => !keys[name]);
	};

	const registry = new SessionRegistry({
		create: (id) =>
			createLiveSession(id, {
				jev,
				haiku,
				canTalk: () => canTalk(listMissing()),
				readSonioxKey: () => readKeys().soniox,
				saveNote,
				...(providers.transport ? { transport: providers.transport } : {}),
				...(clock ? { clock } : {}),
			}),
		...(clock ? { clock } : {}),
	});

	return {
		readConfig: () => ({
			missing: listMissing(),
			...(canSimulate ? { canSimulate: true as const } : {}),
		}),
		openSession: (owner) => {
			if (!limiter.allow('create', owner.phoneId ?? 'main')) {
				return { ok: false, reason: 'RATE_LIMITED' };
			}

			const sessionId = registry.open(owner);

			return sessionId ? { ok: true, sessionId } : { ok: false, reason: 'FULL' };
		},
		hasSession: (sessionId, phoneId) => registry.isOwned(sessionId, phoneId),
		mayConnect: (sessionId, owner) => registry.mayConnect(sessionId, owner),
		socket: createSocketHandler({ registry, limiter }),
		lastOnScreen: (phoneId) => registry.lastOnScreen(phoneId),
		endRevoked: (hasPhone) => registry.endRevoked(hasPhone),
		// Claude words the news; the other keys have no part in it
		canAnnounce: () => Boolean(readKeys().anthropic) && registry.canAnnounce,
		announce: (news) => registry.announce(news),
		sayLine: (news) => registry.sayLine(news),
		stop: () => registry.stop(),
	};
};
