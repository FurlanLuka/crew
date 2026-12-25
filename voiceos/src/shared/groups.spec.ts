import { describe, expect, it } from 'bun:test';
import { nextGroupId, normalizeGroups, toGroupName } from './groups.js';
import type { SessionGroup } from './protocol.js';

const group = (id: string, refs: string[], name = id): SessionGroup => ({
	id,
	name,
	refs,
});

describe('normalizeGroups', () => {
	it('members no longer active are dropped; a group left with one dissolves, and an empty one', () => {
		const groups = [group('g1', ['a/main', 'b/main', 'c/main']), group('g2', ['d/main', 'e/main'])];

		expect(normalizeGroups(groups, ['a/main', 'c/main', 'd/main'])).toEqual([
			group('g1', ['a/main', 'c/main']),
		]);
		expect(normalizeGroups(groups, [])).toEqual([]);
	});

	it('a ref in two groups stays in the first; members follow the active order', () =>
		expect(
			normalizeGroups(
				[group('g1', ['b/main', 'a/main']), group('g2', ['a/main', 'c/main', 'd/main'])],
				['a/main', 'b/main', 'c/main', 'd/main'],
			),
		).toEqual([group('g1', ['a/main', 'b/main']), group('g2', ['c/main', 'd/main'])]));

	it('a setup ref is never a member', () =>
		expect(normalizeGroups([group('g1', ['setup', 'a/main'])], ['setup', 'a/main'])).toEqual([]));

	it('nothing to change → the same array', () => {
		const groups = [group('g1', ['a/main', 'b/main'])];

		expect(normalizeGroups(groups, ['a/main', 'b/main', 'c/main'])).toBe(groups);
	});
});

describe('nextGroupId', () => {
	it('the lowest g<n> no group holds, also after groups were loaded from the file', () => {
		expect(nextGroupId([])).toBe('g1');
		expect(nextGroupId([group('g1', []), group('g3', [])])).toBe('g2');
		expect(nextGroupId([group('g1', []), group('g2', [])])).toBe('g3');
	});
});

describe('toGroupName', () => {
	it('trimmed, spacing folded, cut at 40 with no trailing space; blank → no name', () => {
		expect(toGroupName('  store   front ')).toBe('store front');
		expect(toGroupName(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
		expect(toGroupName('   ')).toBe('');
	});
});
