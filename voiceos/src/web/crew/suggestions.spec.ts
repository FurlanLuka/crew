import { describe, expect, it } from 'bun:test';
import { listSuggestions } from './suggestions.js';

describe('listSuggestions', () => {
	it('no repos yet → finding them comes first', () =>
		expect(listSuggestions([])[0]).toStartWith('Find the repos'));

	it.each([
		[['signals'], 'Make a workstream with signals, and start its dev servers'],
		[
			['store-front', 'store-api', 'admin'],
			'Make a workstream with store-front and store-api, and start its dev servers',
		],
	])('%p → a workstream of the first two', (repos, first) =>
		expect(listSuggestions(repos)[0]).toBe(first),
	);
});
