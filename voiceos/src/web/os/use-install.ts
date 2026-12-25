// Saving the page to a phone's home screen: the browser's own install prompt where it has one
// (Chrome and others fire beforeinstallprompt; iPhone has none), and whether the guide was waved off.
import { useEffect, useState } from 'react';

interface InstallPromptEvent extends Event {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// Fired once, early, often before the page has drawn: kept from the first moment for the button.
let heldPrompt: InstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();

if (typeof window !== 'undefined') {
	window.addEventListener('beforeinstallprompt', (event) => {
		event.preventDefault();
		heldPrompt = event as InstallPromptEvent;

		for (const listener of promptListeners) {
			listener();
		}
	});
}

const useInstallPrompt = (): InstallPromptEvent | null => {
	const [prompt, setPrompt] = useState(heldPrompt);

	useEffect(() => {
		const update = () => setPrompt(heldPrompt);

		promptListeners.add(update);

		return () => {
			promptListeners.delete(update);
		};
	}, []);

	return prompt;
};

// A prompt can be shown once.
const forgetInstallPrompt = (): void => {
	heldPrompt = null;
};

const DISMISSED_KEY = 'voiceos.installDismissed';

export const readInstallDismissed = (): boolean => {
	try {
		return sessionStorage.getItem(DISMISSED_KEY) === '1';
	} catch {
		return false;
	}
};

const writeInstallDismissed = (): void => {
	try {
		sessionStorage.setItem(DISMISSED_KEY, '1');
	} catch {
		// Blocked storage: the guide comes back on the next load.
	}
};

export const isStandalone = (): boolean =>
	typeof window !== 'undefined' &&
	(window.matchMedia('(display-mode: standalone)').matches ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true);

interface Install {
	// The browser offers an Install button of its own.
	canPrompt: boolean;
	install: () => Promise<void>;
	dismiss: () => void;
}

// Ask the browser to install, and stay away once waved off.
export const useInstall = (onDismiss: () => void): Install => {
	const prompt = useInstallPrompt();

	const dismiss = () => {
		writeInstallDismissed();
		onDismiss();
	};

	return {
		canPrompt: prompt !== null,
		dismiss,
		install: async () => {
			if (!prompt) {
				return;
			}

			await prompt.prompt();
			const choice = await prompt.userChoice;

			forgetInstallPrompt();

			if (choice.outcome === 'accepted') {
				dismiss();
			}
		},
	};
};
