import { describe, expect, it } from 'bun:test';
import { keepLineBreaks } from './markdown.js';

describe('keepLineBreaks', () => {
	it('single line breaks become hard breaks; blank lines and fenced code are left alone', () => {
		expect(keepLineBreaks('Task #3: pwd check\nStatus: Done\n\nBranch task/a1')).toBe(
			'Task #3: pwd check  \nStatus: Done\n\nBranch task/a1',
		);
		expect(keepLineBreaks('```\nls\npwd\n```')).toBe('```\nls\npwd\n```');
	});
});
