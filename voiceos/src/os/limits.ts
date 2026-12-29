import type { ClientMessage } from '../shared/os-protocol.js';
import type { BucketRule } from './rate-limit.js';

/** `create` is per signed-in browser; the rest are per session. */
export type LimitKind = 'create' | 'turn' | 'voice' | 'report' | 'dictation';

/** Live sessions at once: a few tabs and phones, never a leak that grows. */
export const MAX_SESSIONS = 20;

export const LIMITS: Record<LimitKind, BucketRule> = {
	create: { capacity: 10, refillMs: 6_000 },
	// Each may cost a model call
	turn: { capacity: 20, refillMs: 500 },
	// Each opens a billed voice line
	voice: { capacity: 5, refillMs: 12_000 },
	// The browser batches reports to a few a second; this only stops a page that doesn't
	report: { capacity: 20, refillMs: 100 },
	// Edits of a dictated text, sent as the person types
	dictation: { capacity: 20, refillMs: 100 },
};

/** Which budget a browser message spends; null for the free ones (replies to the server, focus moves). */
export const limitKindOf = (message: ClientMessage): LimitKind | null => {
	switch (message.type) {
		case 'say':
		case 'run_action':
		case 'run_suggestion':
		case 'confirm':
		case 'focus':
		case 'close':
		case 'undo':
		case 'open_announced':
			return 'turn';
		case 'dictation':
			// Sending runs an action; an edit of the box or a cancel does not
			return message.op === 'send' ? 'turn' : 'dictation';
		case 'voice':
			return message.on ? 'voice' : null;
		case 'report':
			return 'report';
		case 'hello':
		case 'tool_result':
		case 'position':
		case 'seen':
		case 'on_screen':
		case 'listen':
			return null;
	}
};

/** A close reason may carry 123 bytes (RFC 6455 §5.5): the sentence is cut there, never mid-character. */
const CLOSE_REASON_BYTES = 123;

export const closeReasonOf = (message: string): string => {
	let reason = message;

	while (Buffer.byteLength(reason) > CLOSE_REASON_BYTES) {
		reason = [...reason].slice(0, -1).join('');
	}

	return reason;
};
