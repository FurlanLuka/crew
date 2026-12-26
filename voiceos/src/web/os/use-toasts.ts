// The tab's own toasts: what went to the API outside the session (the message box, a mode, a
// model). A few at a time, each gone after a while.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tone } from './look.js';

const TOAST_MS = 4_000;
// One with a link waits to be tapped.
const LINK_TOAST_MS = 30_000;
const MAX_SHOWN = 4;

export interface ToastLink {
	label: string;
	url: string;
}

export interface Toast {
	id: number;
	text: string;
	tone: Tone;
	link?: ToastLink | undefined;
}

export const useToasts = () => {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const toastId = useRef(0);
	const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

	const toast = useCallback((text: string, tone: Tone = 'off', link?: ToastLink) => {
		toastId.current += 1;
		const id = toastId.current;

		setToasts((current) => [...current.slice(-(MAX_SHOWN - 1)), { id, text, tone, link }]);
		const timer = setTimeout(
			() => {
				timers.current.delete(timer);
				setToasts((current) => current.filter((each) => each.id !== id));
			},
			link ? LINK_TOAST_MS : TOAST_MS,
		);

		timers.current.add(timer);
	}, []);

	useEffect(() => {
		const held = timers.current;

		return () => {
			for (const timer of held) {
				clearTimeout(timer);
			}
		};
	}, []);

	return { toasts, toast };
};
