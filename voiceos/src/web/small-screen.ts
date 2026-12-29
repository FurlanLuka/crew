// Whether Chat has room for a card beside the big one: read live, so a resized window or a turned
// tablet follows. A phone held sideways is wide and short: still small.
import { useCallback, useSyncExternalStore } from 'react';

// Too short for a strip of sessions above a card.
export const SHORT_SCREEN = '(max-height: 500px)';
// Too narrow for the sidebar, a big card and one beside it. os.css narrows the side card at the same width.
export const TIGHT_SCREEN = '(max-width: 1100px)';
export const SMALL_SCREEN = '(max-width: 600px), (max-height: 500px) and (pointer: coarse)';

const matches = (query: string): boolean =>
	typeof window !== 'undefined' && window.matchMedia(query).matches;

export const useMediaQuery = (query: string): boolean => {
	const subscribe = useCallback(
		(listener: () => void) => {
			const list = window.matchMedia(query);

			list.addEventListener('change', listener);

			return () => list.removeEventListener('change', listener);
		},
		[query],
	);

	return useSyncExternalStore(
		subscribe,
		() => matches(query),
		() => false,
	);
};

export const useIsSmall = (): boolean => useMediaQuery(SMALL_SCREEN);

// Enter is a new line where words are typed on the screen's own keyboard.
export const isTouchFirst = (): boolean => matches('(pointer: coarse)');
