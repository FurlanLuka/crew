// The page's own facts in the server's log (crew server logs --cat=client), once per load: what
// decides whether a microphone can open here at all, on a phone nobody can open devtools on. Sent and
// forgotten: a log line is never worth a retry.
import { API_PREFIX, type ApiPageLog } from '../api/schema.js';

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
	const line: ApiPageLog = {
		level: 'info',
		cat: 'mic',
		msg: 'page facts',
		fields: {
			isSecureContext: window.isSecureContext,
			hasGetUserMedia: typeof navigator.mediaDevices?.getUserMedia === 'function',
			isStandalone: readStandalone(),
			userAgent: navigator.userAgent,
			permission: await readMicPermission(),
		},
	};

	await fetch(`${API_PREFIX}/log/page`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(line),
	}).catch(() => undefined);
};
