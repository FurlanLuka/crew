// On a phone a tapped notification loads crew anew: what is still in the boxes is kept over it.
import { useEffect } from 'react';
import { drafts } from './composer.js';
import { forgetKeptDrafts, keepDrafts } from './kept-drafts.js';

export const useKeptDrafts = (isPhone: boolean): void => {
	useEffect(() => {
		if (!isPhone) {
			return;
		}

		const leave = () => keepDrafts(drafts);

		// Let go only here, where leaving keeps them again.
		forgetKeptDrafts();
		window.addEventListener('pagehide', leave);

		return () => window.removeEventListener('pagehide', leave);
	}, [isPhone]);
};
