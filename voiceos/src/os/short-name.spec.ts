import { describe, expect, it } from 'bun:test';
import type { HaikuClient } from './providers/haiku.js';
import { clipToName, shortNameOf } from './short-name.js';

const WORDS = 'the cart totals are off when a coupon is used';
const nameOf = (name?: () => Promise<string>) =>
	shortNameOf({
		haiku: { ...(name ? { name } : {}) } as unknown as HaikuClient,
		words: WORDS,
		label: 'Add a task',
		turnId: 't1',
	});

describe('clipToName', () => {
	it('short words → themselves, on one line, with no full stop', () =>
		expect(clipToName(' Fix the\ncart  totals. ')).toBe('Fix the cart totals'));

	it('long words → cut between two of them', () => {
		const clipped = clipToName('totals '.repeat(30));

		expect(clipped.length).toBeLessThanOrEqual(80);
		expect(clipped).toEndWith('totals…');
	});

	it('one endless word → cut anyway', () => expect(clipToName('x'.repeat(200))).toHaveLength(80));
});

describe('shortNameOf', () => {
	it('quotes and a full stop around the name → dropped', async () =>
		expect(await nameOf(async () => '“Fix coupon totals.”\n')).toBe('Fix coupon totals'));

	it.each([
		'- Fix coupon totals',
		'• Fix coupon totals',
		'"- Fix coupon totals"',
		'-- Fix coupon totals',
	])('a list mark, %s → dropped: crew takes a leading dash for a flag', async (written) =>
		expect(await nameOf(async () => written)).toBe('Fix coupon totals'),
	);

	it.each<[string, (() => Promise<string>) | undefined]>([
		['no model', undefined],
		['a failure', () => Promise.reject(new Error('down'))],
		['an empty answer', async () => '""'],
		['a paragraph', async () => 'word '.repeat(60)],
	])('%s → the words', async (_what, name) => expect(await nameOf(name)).toBe(WORDS));
});
