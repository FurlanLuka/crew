// Phones changed on this page: every card that shows them reads them again (the Settings list and
// the card beside it read the same thing on their own).
import { useEffect } from 'react';

const listeners = new Set<() => void>();

export const notePhonesChange = (): void => {
	for (const listener of listeners) {
		listener();
	}
};

// refresh: stable, as useCrew's is.
export const usePhonesChange = (refresh: () => void): void => {
	useEffect(() => {
		listeners.add(refresh);

		return () => {
			listeners.delete(refresh);
		};
	}, [refresh]);
};
