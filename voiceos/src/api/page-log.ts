// The page's own lines in the server's log (crew server logs --cat=client): what the microphone did
// on a phone nobody can open devtools on. Bounded, and never able to pass itself off as the server's.
import { createLogger } from '../log.js';
import type { ApiPageLog } from './schema.js';

const log = createLogger('client');

export const MAX_PAGE_LOG_FIELDS_BYTES = 2048;

// The log line's own keys: a page's field may not pass itself off as one of them.
const RESERVED_KEYS = new Set(['ts', 'level', 'cat', 'msg', 'phone', 'area']);

// The page's own category goes in as `area`: `cat` is the line's, always "client", so
// `crew server logs` finds every page line under one category.
export const buildPageLogFields = (
	{ cat, fields }: ApiPageLog,
	phone: string | null,
): Record<string, unknown> => {
	const base = { phone, area: cat };

	if (!fields) {
		return base;
	}

	const size = Buffer.byteLength(JSON.stringify(fields));

	if (size > MAX_PAGE_LOG_FIELDS_BYTES) {
		return { ...base, fieldsDropped: size };
	}

	const own = Object.fromEntries(Object.entries(fields).filter(([key]) => !RESERVED_KEYS.has(key)));

	return { ...own, ...base };
};

export const writePageLog = (line: ApiPageLog, phone: string | null): void => {
	log[line.level](line.msg, buildPageLogFields(line, phone));
};
