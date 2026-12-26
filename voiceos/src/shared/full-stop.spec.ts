import { describe, expect, it } from 'bun:test';
import { withoutFullStop } from './full-stop.js';

describe('withoutFullStop', () => {
	it.each([
		['Fix the totals.', 'Fix the totals'],
		['and so on...', 'and so on...'],
		['v1.2', 'v1.2'],
		['.', ''],
	])('%p → %p', (text, want) => expect(withoutFullStop(text)).toBe(want));
});
