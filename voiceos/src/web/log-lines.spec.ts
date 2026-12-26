import { describe, expect, it } from 'bun:test';
import { isErrorLine } from './log-lines.js';

describe('isErrorLine', () => {
	it.each([
		['KeyError: totals', true],
		['Traceback (most recent call last):', true],
		['connect ECONNREFUSED 127.0.0.1:5432', true],
		['done, errors=0', false],
		['listening on 4301', false],
	])('%s → %p', (line, expected) => {
		expect(isErrorLine(line)).toBe(expected);
	});
});
