// What crew opens on is this browser's own (home/prefs.ts): the row in the list follows a pick on the
// card beside it.
import { useSyncExternalStore } from 'react';
import { type OpeningPage, readOpening, writeOpening } from '../../home/prefs.js';

const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
	listeners.add(listener);

	return () => listeners.delete(listener);
};

export const chooseOpening = (opening: OpeningPage): void => {
	writeOpening(opening);

	for (const listener of listeners) {
		listener();
	}
};

export const useOpening = (): OpeningPage =>
	useSyncExternalStore(subscribe, readOpening, () => 'home' as const);
