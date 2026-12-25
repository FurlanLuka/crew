import { describe, expect, it } from 'bun:test';
import { titleOfMissing } from './MissingKeysCard.js';
import { readConfigFailure, toConfigState } from './use-os-config.js';

describe('toConfigState', () => {
	it('a key missing → the tab says which', () =>
		expect(toConfigState({ missing: ['jev'] })).toEqual({ status: 'missing', keys: ['jev'] }));
	it('none missing → ready', () =>
		expect(toConfigState({ missing: [] })).toEqual({ status: 'ready', config: { missing: [] } }));
});

describe('readConfigFailure', () => {
	it("no code → crew's server is out of reach, said with how to start it", () =>
		expect(readConfigFailure(new TypeError('Failed to fetch'))).toEqual({
			status: 'error',
			message: "Can't reach crew's server. Run crew in a terminal.",
		}));
	it('another refusal → its own words', () =>
		expect(
			readConfigFailure(
				Object.assign(new Error('Voice OS answered something else'), { code: 'INVALID_REPLY' }),
			),
		).toEqual({ status: 'error', message: 'Voice OS answered something else' }));
});

describe('titleOfMissing', () => {
	it.each([
		[['jev' as const], 'Voice OS needs its Jev key'],
		[['jev' as const, 'anthropic' as const], 'Voice OS needs 2 keys'],
	])('%j → "%s"', (missing, title) => expect(titleOfMissing(missing)).toBe(title));
});
