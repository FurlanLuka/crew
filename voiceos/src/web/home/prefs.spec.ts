import { describe, expect, it } from 'bun:test';
import { shouldOpenChat } from './prefs.js';

describe('shouldOpenChat', () => {
	it.each([
		[true, true, false, true],
		// A first run: Home stays, and Home is the first run.
		[true, true, true, false],
		// crew's reads not back yet: nothing decided.
		[true, true, null, false],
		// The crew mark, a link to Home: always Home.
		[false, true, false, false],
		[true, false, false, false],
	])(
		'fresh %p, always %p, first run %p → %p',
		(isFreshHome, isAlwaysChat, isFirstRun, expected) => {
			expect(shouldOpenChat({ isFreshHome, isAlwaysChat, isFirstRun })).toBe(expected);
		},
	);
});
