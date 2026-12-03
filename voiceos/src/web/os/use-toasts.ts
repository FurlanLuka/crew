// The tab's own toasts: what went to the API outside generative-ui (the message box, a mode, a
// model). A few at a time, each gone after a while.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tone } from './look.js';

const TOAST_MS = 4_000;
const MAX_SHOWN = 4;

export interface Toast {
	id: number;
	text: string;
	tone: Tone;
}

export const useToasts = () => {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const toastId = useRef(0);
	const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

	const toast = useCallback((text: string, tone: Tone = 'off') => {
		toastId.current += 1;
		const id = toastId.current;

		setToasts((current) => [...current.slice(-(MAX_SHOWN - 1)), { id, text, tone }]);
		const timer = setTimeout(() => {
			timers.current.delete(timer);
			setToasts((current) => current.filter((each) => each.id !== id));
		}, TOAST_MS);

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
