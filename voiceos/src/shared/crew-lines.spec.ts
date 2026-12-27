import { describe, expect, it } from 'bun:test';
import { readGone } from './crew-lines.js';

describe('readGone', () => {
	it.each([
		["Error: project 'store' not found", 1, { movedTo: null }],
		["Error: project 'store' has no workstream 'wrk1' (have: main)", 1, { movedTo: null }],
		[
			"Error: project 'store' has no workstream 'wrk1': it is 'cart' now (have: cart, main)",
			1,
			{ movedTo: 'store/cart' },
		],
		["Error: project 'store' cannot be read: unexpected end of JSON input", 1, null],
		["Error: repo 'store' not found in pool", 1, null],
		['crew’s server is not answering', -1, null],
		["Error: project 'store' not found", 0, null],
	])('%s (%p) → %p', (stderr, code, gone) => expect(readGone({ code, stderr })).toEqual(gone));
});
