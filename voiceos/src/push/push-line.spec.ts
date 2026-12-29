import { describe, expect, it } from 'bun:test';
import { foldOutcome, FRESH_LINE, isResting, type LineHealth } from './push-line.js';

const NOW = 1_000_000;

const failed = (times: number): LineHealth =>
	Array.from({ length: times }).reduce<LineHealth>(
		(health) => foldOutcome(health, 'retry', NOW),
		FRESH_LINE,
	);

describe('foldOutcome', () => {
	it('failed once or twice → a hiccup; three times → said', () => {
		expect([1, 2, 3].map((times) => failed(times).hasFailed)).toEqual([false, false, true]);
	});

	it('sent → as new; refused → said, and nothing to wait for', () => {
		expect(foldOutcome(failed(3), 'sent', NOW)).toEqual(FRESH_LINE);
		expect(foldOutcome(failed(1), 'refused', NOW)).toEqual({ ...FRESH_LINE, hasFailed: true });
	});
});

describe('isResting', () => {
	it.each([
		[0, 0],
		[1, 5_000],
		[2, 30_000],
		[3, 120_000],
		[9, 120_000],
	])('failed %d times → rests %d ms', (times, wait) => {
		const health = failed(times);

		expect(isResting(health, NOW + wait)).toBe(false);
		expect(isResting(health, NOW + wait - 1)).toBe(wait > 0);
	});

	it('the clock set back → no rest', () => expect(isResting(failed(3), NOW - 1)).toBe(false));
});
