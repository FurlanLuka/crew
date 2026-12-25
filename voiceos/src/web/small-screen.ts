// Whether Voice OS has room for a card beside the big one: read live, so a resized window or a turned
// tablet follows. A phone held sideways is wide and short: still small.
import { useSyncExternalStore } from 'react';

export const SMALL_SCREEN = '(max-width: 600px), (max-height: 500px) and (pointer: coarse)';

const matches = (query: string): boolean =>
	typeof window !== 'undefined' && window.matchMedia(query).matches;

const subscribe = (listener: () => void): (() => void) => {
	const query = window.matchMedia(SMALL_SCREEN);

	query.addEventListener('change', listener);

	return () => query.removeEventListener('change', listener);
};

export const useIsSmall = (): boolean =>
	useSyncExternalStore(
		subscribe,
		() => matches(SMALL_SCREEN),
		() => false,
	);

// Enter is a new line where words are typed on the screen's own keyboard.
export const isTouchFirst = (): boolean => matches('(pointer: coarse)');
