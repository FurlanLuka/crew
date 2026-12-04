// What the message box shows, pure: its hint, whether generative-ui's dictation is this box's, the
// words still being heard, and whether a dictation that ended went to the session.
import type { Capture } from '@furlanluka/gen-ui-workspace/protocol';
import type { ApiSession } from '../../api/schema.js';

// The session pane's send action: its dictated text is the message (session-tools.tsx).
export const SEND_ACTION = 'send';

interface PlaceholderParams {
	title: string;
	isPhone: boolean;
	isDictating: boolean;
	// The mic works: the session server is connected.
	canDictate: boolean;
}

export const placeholderOf = ({
	title,
	isPhone,
	isDictating,
	canDictate,
}: PlaceholderParams): string => {
	if (isDictating) {
		return 'Just talk. Everything you say goes in here.';
	}

	if (isPhone) {
		return canDictate ? 'Message, or tap the mic' : 'Message';
	}

	return `Message ${title} · Enter sends${canDictate ? ' · the mic dictates word for word' : ''}`;
};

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

// A dictation that ended went to the session when its words are there now: queued, or its newest
// line from the developer.
export const wasSentAs = (session: ApiSession, text: string): boolean => {
	const words = text.trim();
	const said = session.stream.items.findLast((item) => item.kind === 'user');

	return (
		words !== '' &&
		(session.queue.some((queued) => queued.text.trim() === words) ||
			(said?.kind === 'user' && said.text.trim() === words))
	);
};
