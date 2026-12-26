import { describe, expect, it } from 'bun:test';
import { formatAge } from './working.js';

describe('formatAge', () => {
	it.each([
		[0, '0s'],
		[59_000, '59s'],
		[60_000, '1m'],
		[180_000, '3m'],
		[89 * 60_000, '89m'],
		[90 * 60_000, '2h'],
		[47 * 3_600_000, '47h'],
		[48 * 3_600_000, '2d'],
	])('%p ms → %p', (durationMs, expected) => expect(formatAge(durationMs)).toBe(expected));
});
