import { describe, expect, it } from 'bun:test';
import { isToFinish, labelOf } from './sentence.js';

describe('a sentence for Setup', () => {
	it.each([
		['Rename store/main to ', 'Rename store/main to…', true],
		['Add another repo: ', 'Add another repo…', true],
		[
			'Make a workstream like store/main, called ',
			'Make a workstream like store/main, called…',
			true,
		],
		['What can you do?', 'What can you do?', false],
	])('%p → %p', (words, label, isOpen) => {
		expect(labelOf(words)).toBe(label);
		expect(isToFinish(words)).toBe(isOpen);
	});
});
