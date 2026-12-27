// Chat's socket: frames checked, counted against their budget and handed on. What a
// message does is client-dispatch.ts's; whose session it is was settled before the upgrade.
import { createLogger } from '../log.js';
import { CLOSE_CODE, clientMessageSchema, type ServerMessage } from '../shared/os-protocol.js';
import { brokenResultRequestId, dispatch } from './client-dispatch.js';
import { type LimitKind, limitKindOf } from './limits.js';
import type { LiveSession } from './live-session.js';
import { SPOKEN } from './session/outcome.js';
import type { RateLimiter } from './rate-limit.js';
import type { BrowserSocket, SessionRegistry } from './registry.js';
import { safeJson } from '../shared/safe-json.js';

const log = createLogger('os');

/** Audio frames are small, and so is every message: a bigger one is not this page's. */
const MAX_FRAME_BYTES = 1_000_000;
/** RFC 6455: the message is too big to process. */
const TOO_BIG = 1009;

const frame = (message: ServerMessage): string => JSON.stringify(message);

export interface OsSocketHandler {
	open: (sessionId: string, socket: BrowserSocket) => void;
	message: (
		sessionId: string,
		socket: BrowserSocket,
		raw: string | Uint8Array<ArrayBuffer>,
	) => Promise<void>;
	close: (sessionId: string, socket: BrowserSocket) => void;
}

interface CreateSocketHandlerParams {
	registry: SessionRegistry;
	limiter: RateLimiter<LimitKind>;
}

export const createSocketHandler = ({
	registry,
	limiter,
}: CreateSocketHandlerParams): OsSocketHandler => {
	const onText = async (
		sessionId: string,
		{ socket, live, raw }: { socket: BrowserSocket; live: LiveSession; raw: string },
	): Promise<void> => {
		const value = safeJson(raw);
		const parsed = clientMessageSchema.safeParse(value);

		if (!parsed.success) {
			log.warn('malformed frame refused', { issues: parsed.error.issues.length });
			const requestId = brokenResultRequestId(value);

			// A reply the browser could not shape: its run fails now rather than waiting out its timeout.
			if (requestId) {
				live.session.link.fail(requestId, 'INVALID_RESULT');
			}

			socket.send(frame({ type: 'error', code: 'MALFORMED', message: 'frame refused' }));

			return;
		}

		const message = parsed.data;
		const kind = limitKindOf(message);

		if (kind && !limiter.allow(kind, sessionId)) {
			log.warn('message refused: too many', { kind });

			if (kind === 'voice') {
				// The page waits for an answer about voice: a line still open is one, else it could not start.
				if (live.relay.isOn) {
					live.relay.repeatStatus();
				} else {
					live.relay.failed({ message: SPOKEN.voiceTooOften });
				}
			} else if (kind !== 'report') {
				// Nobody asked for a report: it is dropped without a "slow down" on screen.
				socket.send(
					frame({
						type: 'error',
						code: 'RATE_LIMITED',
						message: 'Too many requests; slow down a little.',
					}),
				);
			}

			return;
		}

		try {
			await dispatch(
				{
					live,
					close: (code, reason) => socket.close(code, reason),
					onSeen: () => registry.looked(sessionId),
					onScreen: (isOn) => registry.onScreen(sessionId, isOn),
				},
				message,
			);
		} catch (error) {
			log.error('dispatch failed', { type: message.type, error: String(error) });

			// The socket may have closed while it ran.
			if (registry.current(sessionId, socket)) {
				socket.send(
					frame({ type: 'error', code: 'DISPATCH_FAILED', message: "That didn't go through." }),
				);
			}
		}
	};

	return {
		open: (sessionId, socket) => {
			// Forgotten between the upgrade's check and its open.
			if (!registry.connect(sessionId, socket)) {
				socket.close(CLOSE_CODE.UNKNOWN_SESSION, 'unknown session');
			}
		},
		message: async (sessionId, socket, raw) => {
			const live = registry.current(sessionId, socket);

			if (!live) {
				return;
			}

			if (raw.length > MAX_FRAME_BYTES) {
				log.warn('frame refused: too big', { bytes: raw.length });
				socket.close(TOO_BIG, 'frame too big');

				return;
			}

			if (typeof raw !== 'string') {
				live.relay.audio(raw);

				return;
			}

			await onText(sessionId, { socket, live, raw });
		},
		close: (sessionId, socket) => registry.disconnect(sessionId, socket),
	};
};
