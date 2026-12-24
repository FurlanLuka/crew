// Whether the window is too narrow for the box to hold the session's chips beside the words. Followed
// as it changes: an iPad's window is resized with the page open.
import { useSyncExternalStore } from 'react';

const NARROW = '(max-width: 700px)';

const subscribe = (onChange: () => void) => {
	const query = window.matchMedia(NARROW);

	query.addEventListener('change', onChange);

	return () => query.removeEventListener('change', onChange);
};

export const useIsNarrow = (): boolean =>
	useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches);
