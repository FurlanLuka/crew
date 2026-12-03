import { describe, expect, it } from 'bun:test';
import { task } from './spec-fixtures.js';
import { placeTaskCards } from './task-cards.js';

const items = [
	{ id: 'a', at: Date.parse('2026-12-01T10:00:00Z') },
	{ id: 'b', at: Date.parse('2026-12-01T10:05:00Z') },
	{ id: 'c', at: Date.parse('2026-12-01T10:09:00Z') },
];

describe('placeTaskCards', () => {
	it('a task → after the last line before it was made', () =>
		expect(
			placeTaskCards(items, [task(2, { created: '2026-12-01T10:06:00Z' })])
				.get('b')
				?.map((t) => t.n),
		).toEqual([2]));

	it('made before every line shown → after the first; no lines → nowhere', () => {
		expect([
			...placeTaskCards(items, [task(1, { created: '2026-11-30T10:00:00Z' })]).keys(),
		]).toEqual(['a']);
		expect(placeTaskCards([], [task(1)]).size).toBe(0);
	});
});
