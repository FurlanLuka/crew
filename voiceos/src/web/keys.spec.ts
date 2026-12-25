import { describe, expect, it } from 'bun:test';
import type { CrewReply } from './setup/api.js';
import { type KeyStatusRow, describeOsKeys, readOptionalKeyState } from './keys.js';

const ran = (code: number, stderr = ''): CrewReply => ({ code, stdout: '', stderr });
const ROWS: KeyStatusRow[] = [
	{ name: 'soniox', set: true },
	{ name: 'jev', set: true, optional: true },
	{ name: 'anthropic', set: false, optional: true },
];

describe('readOptionalKeyState', () => {
	it('crew listed the key → set or missing, as it says', () => {
		const read = { data: ROWS, reply: ran(0), isLoading: false };

		expect(readOptionalKeyState(read, 'jev')).toEqual({ kind: 'set' });
		expect(readOptionalKeyState(read, 'anthropic')).toEqual({ kind: 'missing' });
	});

	it('crew has not answered yet → loading, never "not set"', () =>
		expect(readOptionalKeyState({ data: null, reply: null, isLoading: true }, 'jev')).toEqual({
			kind: 'loading',
		}));

	it("crew refused → an error with crew's line", () =>
		expect(
			readOptionalKeyState(
				{ data: null, reply: ran(1, 'crew: no such command'), isLoading: false },
				'jev',
			),
		).toEqual({ kind: 'error', line: 'crew: no such command' }));

	it('a key crew does not list → unknown, neither set nor missing', () =>
		expect(
			readOptionalKeyState({ data: ROWS.slice(0, 1), reply: ran(0), isLoading: false }, 'jev'),
		).toEqual({ kind: 'unknown' }));
});

describe('describeOsKeys', () => {
	const said = (rows: KeyStatusRow[]) =>
		describeOsKeys({ data: rows, reply: ran(0), isLoading: false });

	it('one missing → named; two → counted; none → nothing', () => {
		expect(said(ROWS)).toBe('Needs its Anthropic key');
		expect(said(ROWS.map((row) => ({ ...row, set: row.name === 'soniox' })))).toBe('Needs 2 keys');
		expect(said(ROWS.map((row) => ({ ...row, set: true })))).toBeNull();
	});

	it('crew has not answered → nothing claimed', () =>
		expect(describeOsKeys({ data: null, reply: null, isLoading: true })).toBeNull());
});
