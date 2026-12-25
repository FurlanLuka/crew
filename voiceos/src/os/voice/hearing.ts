import { wordsOf } from '../session/dictation.js';

/** How long the person must stop between two words for a send word after them to be a command, not text */
export const PAUSE_MS = 700;

/**
 * The words of one utterance as they are heard, and where the person paused: a send word said last only sends
 * after one. Read from when each word first shows in the hearing, not from its punctuation.
 */
export interface Hearing {
	words: string[];
	/** When the words last changed: a new word, or the last one heard in full */
	changedAt: number;
	/** The word counts after which a pause came */
	pauses: number[];
	/** Counts each change of the words: a wait for them to settle is over when it has moved */
	revision: number;
}

export const EMPTY_HEARING: Hearing = { words: [], changedAt: 0, pauses: [], revision: 0 };

/** What is being heard now, final and not. */
export const foldHearing = (hearing: Hearing, heard: string, now: number): Hearing => {
	const words = wordsOf(heard).map((w) => w.word);
	const before = hearing.words;

	if (words.length === before.length && words.every((w, i) => w === before[i])) {
		return hearing;
	}

	const hasPaused =
		before.length > 0 && words.length > before.length && now - hearing.changedAt >= PAUSE_MS;
	// Fewer words: the next utterance began
	const kept = words.length < before.length ? [] : hearing.pauses;

	return {
		words,
		changedAt: now,
		pauses: hasPaused ? [...kept, before.length] : kept,
		revision: hearing.revision + 1,
	};
};

/** The utterance is finished; the next one starts with no pauses. A wait for its words to settle is over. */
export const finishHearing = (hearing: Hearing): Hearing => ({
	...hearing,
	words: [],
	pauses: [],
	revision: hearing.revision + 1,
});
