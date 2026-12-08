// What the message box shows: its hint, whether generative-ui's dictation is this box's, the words
// still being heard, and the send action telling it that a dictation's words went.
import type { Capture } from '@furlanluka/gen-ui-workspace/protocol';

// The session pane's send action: its dictated text is the message (session-tools.tsx).
export const SEND_ACTION = 'send';

interface PlaceholderParams {
	title: string;
	isPhone: boolean;
	isDictating: boolean;
	// The mic works: the session server is connected.
	canDictate: boolean;
	// Voice is on: "input" said to this card opens the dictation.
	isListening: boolean;
}

export const placeholderOf = ({
	title,
	isPhone,
	isDictating,
	canDictate,
	isListening,
}: PlaceholderParams): string => {
	if (isDictating) {
		return 'Just talk. Everything you say goes in here.';
	}

	const isHeard = canDictate && isListening;

	if (isPhone) {
		if (isHeard) {
			return 'Say “input”, then “send”';
		}

		return canDictate ? 'Message, or tap the mic' : 'Message';
	}

	if (isHeard) {
		return 'Say “input” to start a message · “send” to send';
	}

	return `Message ${title} · Enter sends${canDictate ? ' · the mic dictates word for word' : ''}`;
};

// "Input." said to start a message: gen-ui 0.3.1 dictates the words that picked the send action,
// that word included, so the box drops it. Only the word alone or set apart by punctuation: "input
// validation fails" is a message.
const START_WORD = /^\s*input(?:[.!,:;]+\s*|\s*$)/i;

export const withoutStartWord = (text: string): string | null =>
	START_WORD.test(text) ? text.replace(START_WORD, '').trim() : null;

// A dictation belongs to one pane's action: another pane's, or another action's, is not this box's.
export const isDictatingHere = (capture: Capture | null | undefined, paneId: string): boolean =>
	capture?.paneId === paneId && capture.actionId === SEND_ACTION;

// The words still being heard, for under the box. The session server says an utterance again as
// "listening" once it has been taken (as text or as a command), so the last one taken is not new.
export const liveWordsOf = (hearing: string, lastTaken: string): string => {
	const words = hearing.trim();

	return words && words !== lastTaken ? words : '';
};

// The last utterance taken, as heard words move on: other words heard mean a new utterance, so the
// same words said again after them show (a repeated "run the tests" is still heard).
export const takenAfter = (lastTaken: string, hearing: string): string => {
	const words = hearing.trim();

	return words && words !== lastTaken ? '' : lastTaken;
};

// A message the send action got the session to take, by the session's ref: the dictation's own
// outcome, so a box whose dictation ended knows its words went whatever the stream then shows (an
// aside, words merged into a queued message). Told by the action, heard by every box on the tab.
type SentListener = (ref: string) => void;

const sentListeners = new Set<SentListener>();

export const noteSent = (ref: string): void => {
	for (const listener of sentListeners) {
		listener(ref);
	}
};

export const onSent = (listener: SentListener): (() => void) => {
	sentListeners.add(listener);

	return () => {
		sentListeners.delete(listener);
	};
};
