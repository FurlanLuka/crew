// Copies words to the clipboard, and says so for a moment. An insecure origin has no clipboard: the
// button stays as it is, and the words are on the page to select.
import { useEffect, useState } from 'react';

const SAID_MS = 2_000;

export const useCopy = (words: string): { isCopied: boolean; copy: () => void } => {
	const [isCopied, setIsCopied] = useState(false);

	useEffect(() => {
		if (!isCopied) {
			return;
		}

		const timer = setTimeout(() => setIsCopied(false), SAID_MS);

		return () => clearTimeout(timer);
	}, [isCopied]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(words);
			setIsCopied(true);
		} catch {
			setIsCopied(false);
		}
	};

	return { isCopied, copy: () => void copy() };
};
