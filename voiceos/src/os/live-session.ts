import type { ServerMessage } from '../shared/os-protocol.js';
import { Announcer } from './announcer.js';
import type { Clock } from './clock.js';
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
	/** A browser connected: messages go to it until `detach` */
	attach: (send: (message: ServerMessage) => void) => void;
	detach: () => void;
	/** Gone for good: voice ends, nothing more is announced, pending tool runs fail, timers stop */
	dispose: (reason: string) => void;
}

export const createLiveSession = (
	id: string,
	{ jev, haiku, readSonioxKey, transport, clock, saveNote }: LiveSessionDeps,
): LiveSession => {
	const timed = clock ? { clock } : {};
	const session = new WorkspaceSession({ id, ...timed });
	const observer: Observer = new Observer({
		session,
		jev,
		haiku,
		confMin: CONF_MIN,
		// Read only once a turn runs, after the relay below exists
		compose: () => !relay.isOn,
		...(saveNote ? { saveNote } : {}),
		...timed,
	});
	const relay: OmnioRelay = new OmnioRelay({
		session,
		observer,
		readKey: readSonioxKey,
		...(transport ? { transport } : {}),
		...timed,
	});
	const announcer = new Announcer({
		session,
		voice: relay,
		isTurning: () => observer.isTurning,
		...timed,
	});
	const unsubscribe = session.onState(() => relay.publishState());

	return {
		session,
		observer,
		relay,
		announcer,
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
