import { describe, expect, it } from 'bun:test';
import { readGenuiState } from './use-genui-config.js';

describe('readGenuiState', () => {
	it('GENUI_OFF → off: the tab names the key to set', () =>
		expect(readGenuiState(Object.assign(new Error('x'), { code: 'GENUI_OFF' }))).toEqual({
			status: 'off',
		}));
	it("no code → crew's server is out of reach, said with how to start it", () =>
		expect(readGenuiState(new TypeError('Failed to fetch'))).toEqual({
			status: 'error',
			message: "Can't reach crew's server. Run crew in a terminal.",
		}));
	it('another refusal → its own words', () =>
		expect(
			readGenuiState(
				Object.assign(new Error('Voice OS answered something else'), { code: 'INVALID_REPLY' }),
			),
		).toEqual({
			status: 'error',
			message: 'Voice OS answered something else',
		}));
});
