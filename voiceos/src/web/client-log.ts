// The page's own facts in the server's log (crew server logs --cat=client): what the mic did on a
// phone nobody can open devtools on. Sent and forgotten: a log line is never worth a retry.
import { API_PREFIX, type ApiPageLog } from '../api/schema.js';

export const clientLog = (
	level: ApiPageLog['level'],
	cat: string,
	msg: string,
	fields?: Record<string, unknown>,
): void => {
	const line: ApiPageLog = { level, cat, msg, ...(fields ? { fields } : {}) };

	void fetch(`${API_PREFIX}/log/page`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(line),
	}).catch(() => undefined);
};
