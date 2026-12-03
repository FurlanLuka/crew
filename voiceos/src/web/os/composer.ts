// What the message box shows, pure: its hint, and whether generative-ui's dictation is this box's.
import type { Capture } from '@furlanluka/gen-ui-workspace/protocol';

// The session pane's send action: its dictated text is the message (session-tools.tsx).
export const SEND_ACTION = 'send';

interface PlaceholderParams {
	title: string;
	isPhone: boolean;
	isDictating: boolean;
}

export const placeholderOf = ({ title, isPhone, isDictating }: PlaceholderParams): string => {
	if (isDictating) {
		return 'Just talk. Everything you say goes in here.';
	}

	return isPhone
		? 'Message, or tap the mic'
		: `Message ${title} · Enter sends · the mic dictates word for word`;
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
