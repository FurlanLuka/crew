import { describe, expect, it } from 'bun:test';
import { evictOldest } from './bounded.js';

describe('evictOldest', () => {
	it.each([
		['a map over the limit', ['a', 'b', 'c', 'd'], 2, ['c', 'd']],
		['a map at the limit', ['a', 'b'], 2, ['a', 'b']],
		['a map under the limit', ['a'], 2, ['a']],
		['a limit of zero', ['a', 'b'], 0, []],
	] as const)('%s → the newest ones are kept', (_name, keys, max, kept) => {
		const items = new Map(keys.map((k) => [k, 1]));

		evictOldest(items, max);

		expect([...items.keys()]).toEqual([...kept]);
	});

	it('a set over the limit → the first added go first', () => {
		const items = new Set(['a', 'b', 'c']);

		evictOldest(items, 1);

		expect([...items]).toEqual(['c']);
	});

	it('an array over the limit → trimmed from the front, in place', () => {
		const items = ['a', 'b', 'c'];

		evictOldest(items, 2);

		expect(items).toEqual(['b', 'c']);
	});
});
