import { type RefObject, useEffect } from 'react';

export type DismissedBy = 'escape' | 'outside';

// A small menu closes on Escape, a press outside it, or the keyboard moving on.
export const useDismiss = (
	isOpen: boolean,
	wrapRef: RefObject<HTMLElement | null>,
	onDismiss: (by: DismissedBy) => void,
): void => {
	useEffect(() => {
		if (!isOpen) {
			return;
		}

		const close = (event: Event) => {
			if (event instanceof KeyboardEvent) {
				if (event.key === 'Escape') {
					// Closes the menu only: the page's own Esc, which skips handled keys, would also leave the view.
					event.preventDefault();
					onDismiss('escape');
				}

				return;
			}

			if (!wrapRef.current?.contains(event.target as Node)) {
				onDismiss('outside');
			}
		};

		document.addEventListener('pointerdown', close);
		document.addEventListener('keydown', close);
		document.addEventListener('focusin', close);

		return () => {
			document.removeEventListener('pointerdown', close);
			document.removeEventListener('keydown', close);
			document.removeEventListener('focusin', close);
		};
	}, [isOpen, wrapRef, onDismiss]);
};
