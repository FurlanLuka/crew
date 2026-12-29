// A quiet line waved away for good in this browser.
import { useState } from 'react';

export const useDismissed = (key: string): [boolean, () => void] => {
	const [isDismissed, setIsDismissed] = useState(() => {
		try {
			return localStorage.getItem(key) === '1';
		} catch {
			return false;
		}
	});

	const dismiss = () => {
		setIsDismissed(true);

		try {
			localStorage.setItem(key, '1');
		} catch {
			// Blocked storage: the line comes back on the next load.
		}
	};

	return [isDismissed, dismiss];
};
