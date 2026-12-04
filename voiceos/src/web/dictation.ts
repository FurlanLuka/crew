// Where a dictation's words go in the box: pure, so the desktop composer and the phone's bar agree.
import type { View } from '../shared/protocol.js';

// The words as heard, after anything already typed: a dictation never replaces what is in the box.
export const appendDictation = (typed: string, words: string): string => {
	if (!words.trim()) {
		return typed;
	}

	return typed.trim() ? `${typed.trimEnd()} ${words}` : words;
};

// What the box shows while words are still coming: the typed text, then the live words after it.
export const readDictatingField = (typed: string, live: string | null): string =>
	live ? appendDictation(typed, live) : typed;

export const formatElapsed = (ms: number): string => {
	const seconds = Math.max(0, Math.floor(ms / 1000));

	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

// The screen a dictation belongs to: the box it started in. Moving to another one cancels it, so
// words heard for one session never land in another's box. Where a session was opened from is
// the same screen.
export const readDictationScreen = (view: View): string => {
	switch (view.kind) {
		case 'session':
			return `session:${view.ref}`;
		case 'activate':
			return `activate:${view.machine ?? ''}`;
		default:
			return view.kind;
	}
};
