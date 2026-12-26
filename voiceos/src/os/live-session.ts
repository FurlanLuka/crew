import type { ServerMessage } from '../shared/os-protocol.js';
import { Announcer, type News } from './announcer.js';
import { type Clock, SYSTEM_CLOCK } from './clock.js';
import { MESSAGE_HOLD_MS } from './message-hold.js';
import { Observer } from './observer.js';
import type { HaikuClient } from './providers/haiku.js';
import type { JevClient } from './providers/jev.js';
import { WorkspaceSession } from './session/session.js';
import { OmnioRelay } from './voice/omnio-relay.js';
import type { OmnioTransport } from './voice/omnio-socket.js';

/** Below this Jev is not sure enough to act on its pick. */
const CONF_MIN = 0.6;

/** What a session needs from outside: the models, and where a debug note goes. */
export interface LiveSessionDeps {
	jev: JevClient;
	haiku: HaikuClient;
	readSonioxKey: () => string | null;
	/** Every voice key is set. Without one words are only written down, and no provider is asked */
	canTalk: () => boolean;
	transport?: OmnioTransport;
	clock?: Clock;
	saveNote?: (note: string) => void;
}

/** One person's workspace with everything that serves it: the turn observer, the voice line and the news. */
export interface LiveSession {
	session: WorkspaceSession;
	observer: Observer;
	relay: OmnioRelay;
	announcer: Announcer;
	/** Voice is on, the person is listening, and the card this news opens is the one in play */
	isTalkingWith: (news: Pick<News, 'open'>) => boolean;
	/** A dictation is open, or opens within `ms` */
	whenDictating: (ms: number) => Promise<boolean>;
	/** A browser connected: messages go to it until `detach` */
	attach: (send: (message: ServerMessage) => void) => void;
	detach: () => void;
	/** Gone for good: voice ends, nothing more is announced, pending tool runs fail, timers stop */
	dispose: (reason: string) => void;
}

export const createLiveSession = (
	id: string,
	{ jev, haiku, readSonioxKey, canTalk, transport, clock, saveNote }: LiveSessionDeps,
): LiveSession => {
	const timed = clock ? { clock } : {};
	const session = new WorkspaceSession({ id, ...timed });
	const observer: Observer = new Observer({
		session,
		jev,
		haiku,
		confMin: CONF_MIN,
		// Read only once a turn runs, after the relay below exists
		compose: () => !relay.isOn || session.isPaused,
		// What is typed or clicked is a request whatever the microphone was turned on for
		canTalk: (source) => canTalk() && (source === 'typed' || source === 'click' || relay.canTalk),
		messageHoldMs: MESSAGE_HOLD_MS,
		onUnsent: (text, outcome) => relay.tellUnsent(text, outcome),
		...(saveNote ? { saveNote } : {}),
		...timed,
	});
	const relay: OmnioRelay = new OmnioRelay({
		session,
		observer,
		readKey: readSonioxKey,
		canTalk,
		...(transport ? { transport } : {}),
		...timed,
	});
	const announcer = new Announcer({
		session,
		voice: relay,
		isTurning: () => observer.isTurning,
		...timed,
	});
	const unsubscribe = session.onState(() => {
		relay.publishState();

		// A line opened to write words down ends with them: every minute it stays open is billed
		if (!relay.canTalk && relay.isLive && !session.isDictating) {
			relay.stop('nothing left to write down');
		}
	});

	const whenDictating = async (ms: number): Promise<boolean> => {
		await session.settled();

		if (session.isDictating) {
			return true;
		}

		return new Promise((resolve) => {
			const settle = (isOpen: boolean) => {
				forget();
				cancel();
				resolve(isOpen);
			};

			const forget = session.onState(() => {
				if (session.isDictating) {
					settle(true);
				}
			});
			const cancel = (clock ?? SYSTEM_CLOCK).after(ms, () => settle(false));
		});
	};

	return {
		session,
		observer,
		relay,
		announcer,
		isTalkingWith: ({ open }) =>
			open !== undefined &&
			relay.isOn &&
			relay.canTalk &&
			!session.isPaused &&
			session.isShowing(open),
		whenDictating,
		attach: (send) => session.connect(send),
		detach: () => session.disconnect(),
		dispose: (reason) => {
			unsubscribe();
			relay.stop(reason);
			announcer.stop();
			session.dispose();
		},
	};
};
