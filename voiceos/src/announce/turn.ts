import type { SpokenTag } from '../shared/spoken-tags.js';
import type { Narration } from './narrator-prompt.js';
import { cleanSpokenText } from './speech-text.js';

// Only a runaway is cut: the session wrote its line to be heard, closing question included.
const SESSION_LINE_MAX_WORDS = 200;

export const cleanSessionLine = (text: string): string =>
	cleanSpokenText(text, SESSION_LINE_MAX_WORDS);

const OWED_FALLBACK_WORDS = 30;

const readFirstSentence = (text: string): string =>
	cleanSpokenText(text.trim().split(/(?<=[.!?])\s+/)[0] ?? '', OWED_FALLBACK_WORDS);

interface SettleOwedReportParams {
	narration: Narration;
	isOwed: boolean;
	sessionText: string;
}

/** An instruction was passed on: the developer waits to hear how it went, even when the narrator found it too small to mention or its call failed. */
export const settleOwedReport = ({
	narration,
	isOwed,
	sessionText,
}: SettleOwedReportParams): Narration => {
	if (!isOwed) {
		return narration;
	}

	const promised = { ...narration, speak: true, priority: 'high' as const };

	return narration.text.trim()
		? promised
		: { ...promised, text: readFirstSentence(sessionText) || 'It finished.' };
};

/** The session said it itself: no summary, and its own line answers what the developer asked. */
export const narrateFromTag = (spoken: SpokenTag): Narration => ({
	speak: true,
	needs_user: spoken.isAsking,
	priority: 'high',
	text: cleanSessionLine(spoken.text),
});
