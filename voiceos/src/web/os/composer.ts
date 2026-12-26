// What the message box shows: its hint, whether the session's dictation is this box's, the words
// still being heard, the send action telling it that a dictation's words went, and words said to the
// session that did not go.
import type { ApiSession } from '../../api/schema.js';
import type { Capture } from '../../shared/os-protocol.js';
import { canActivate } from './look.js';

// The session pane's send action: its text, said to the session or dictated, is the message
// (session-tools.tsx).
export const SEND_ACTION = 'send';
// The mutation it runs.
export const SEND_TOOL = 'send-words';

// Said alone or leading, it opens the dictation.
export const DICTATION_WORD = 'dictation';

// Whether words that are no other request go to the session as they are said: never while it waits on
// an answer, which they would sit behind, and never to one they would have to activate first.
export const takesSpeech = (session: Pick<ApiSession, 'asks' | 'isActive' | 'kind'>): boolean =>
	session.asks.length === 0 && !canActivate(session);

interface PlaceholderParams {
	title: string;
	isSmall: boolean;
	isDictating: boolean;
	// The mic works: crew's server is connected.
	canDictate: boolean;
	// Voice is on: "dictation" said to this card opens the dictation.
	isListening: boolean;
	// "Stop listening" was said: only "listen" is heard.
	isPaused: boolean;
	// What is said to this card goes to its session (takesSpeech).
	isDirect: boolean;
}

export const placeholderOf = ({
	title,
	isSmall,
	isDictating,
	canDictate,
	isListening,
	isPaused,
	isDirect,
}: PlaceholderParams): string => {
	if (isDictating) {
		return 'Just talk. Everything you say goes in here.';
	}

	const isHeard = canDictate && isListening;

	if (isHeard && isPaused) {
		return isSmall
			? 'Not listening · say “listen”'
			: `Message ${title} · not listening, say “listen” to talk`;
	}

	if (isSmall) {
		if (isHeard) {
			return isDirect ? 'Talk to send, or say “dictation”' : 'Say “dictation”, then “send”';
		}

		return canDictate ? 'Message, or tap the mic' : 'Message';
	}

	if (isHeard) {
		return isDirect
			? `What you say goes to ${title} · say “dictation” to write it first`
			: 'Say “dictation” to start a message · “send” to send';
	}

	return `Message ${title} · Enter sends${canDictate ? ' · the mic dictates word for word' : ''}`;
};

// A dictation belongs to one pane's action: another pane's, or another action's, is not this box's.
export const isDictatingHere = (capture: Capture | null | undefined, paneId: string): boolean =>
	capture?.paneId === paneId && capture.actionId === SEND_ACTION;

// The words still being heard, for under the box. crew's server says an utterance again as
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
type SentListener = (ref: string, words: string) => void;

const sentListeners = new Set<SentListener>();

export const noteSent = (ref: string, words: string): void => {
	for (const listener of sentListeners) {
		listener(ref, words);
	}
};

export const onSent = (listener: SentListener): (() => void) => {
	sentListeners.add(listener);

	return () => {
		sentListeners.delete(listener);
	};
};

// Words typed per session, kept while the tab is open: going to another card and back keeps them.
export const drafts = new Map<string, string>();

export const withWords = (draft: string, words: string): string =>
	draft.trim() ? `${draft.trimEnd()}\n${words}` : words;

type KeptListener = (words: string) => void;

// The boxes on screen, by their session's ref.
const boxes = new Map<string, KeptListener>();

// Words said to a session that did not go: into its box when that is on screen, else into its
// draft, where its card finds them.
export const keepWords = (ref: string, words: string): void => {
	const box = boxes.get(ref);

	if (box) {
		box(words);
	} else {
		drafts.set(ref, withWords(drafts.get(ref) ?? '', words));
	}
};

export const onKept = (ref: string, listener: KeptListener): (() => void) => {
	boxes.set(ref, listener);

	return () => {
		if (boxes.get(ref) === listener) {
			boxes.delete(ref);
		}
	};
};
