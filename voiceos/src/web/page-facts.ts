// What decides whether a microphone can open here at all, logged once per load.
import { clientLog } from './client-log.js';

const readStandalone = (): boolean => {
	try {
		return (
			window.matchMedia('(display-mode: standalone)').matches ||
			(navigator as Navigator & { standalone?: boolean }).standalone === true
		);
	} catch {
		return false;
	}
};

// iOS has no permissions.query for the microphone: "unknown" then, never a throw.
const readMicPermission = async (): Promise<string> => {
	try {
		const permission = await navigator.permissions.query({ name: 'microphone' as PermissionName });

		return permission.state;
	} catch {
		return 'unknown';
	}
};

export const logPageFacts = async (): Promise<void> => {
	clientLog('info', 'mic', 'page facts', {
		isSecureContext: window.isSecureContext,
		hasGetUserMedia: typeof navigator.mediaDevices?.getUserMedia === 'function',
		isStandalone: readStandalone(),
		userAgent: navigator.userAgent,
		permission: await readMicPermission(),
	});
};
