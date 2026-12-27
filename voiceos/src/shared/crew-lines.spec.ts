import { describe, expect, it } from 'bun:test';
import { saysNoWorkstream } from './crew-lines.js';

describe('saysNoWorkstream', () => {
	it.each([
		["Error: project 'store' not found", 1, true],
		["Error: project 'store' has no workstream 'wrk1' (have: main)", 1, true],
		["Error: project 'store' cannot be read: unexpected end of JSON input", 1, false],
		["Error: repo 'store' not found in pool", 1, false],
		['crew’s server is not answering', -1, false],
		["Error: project 'store' not found", 0, false],
	])('%s (%p) → %p', (stderr, code, isGone) =>
		expect(saysNoWorkstream({ code, stderr })).toBe(isGone),
	);
});
