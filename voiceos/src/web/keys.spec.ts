import { describe, expect, it } from 'bun:test';
import type { CrewReply } from './setup/api.js';
import { type KeyStatusRow, readOptionalKeyState } from './keys.js';

const ran = (code: number, stderr = ''): CrewReply => ({ code, stdout: '', stderr });
const ROWS: KeyStatusRow[] = [
	{ name: 'soniox', set: true },
	{ name: 'genui', set: true, optional: true },
	{ name: 'genui-announce', set: false, optional: true },
];

describe('readOptionalKeyState', () => {
	it('crew listed the key → set or missing, as it says', () => {
		const read = { data: ROWS, reply: ran(0), isLoading: false };

		expect(readOptionalKeyState(read, 'genui')).toEqual({ kind: 'set' });
		expect(readOptionalKeyState(read, 'genui-announce')).toEqual({ kind: 'missing' });
	});

	it('crew has not answered yet → loading, never "not set"', () =>
		expect(readOptionalKeyState({ data: null, reply: null, isLoading: true }, 'genui')).toEqual({
			kind: 'loading',
		}));

	it("crew refused → an error with crew's line", () =>
		expect(
			readOptionalKeyState(
				{ data: null, reply: ran(1, 'crew: no such command'), isLoading: false },
				'genui',
			),
		).toEqual({ kind: 'error', line: 'crew: no such command' }));

	it('a key crew does not list → unknown, neither set nor missing', () =>
		expect(
			readOptionalKeyState({ data: ROWS, reply: ran(0), isLoading: false }, 'anthropic'),
		).toEqual({ kind: 'unknown' }));
});
