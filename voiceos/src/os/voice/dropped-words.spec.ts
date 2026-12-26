import { describe, expect, it } from 'bun:test';
import { DROP_GRACE_MS, DroppedWords } from './dropped-words.js';
import { HEARING_STALE_MS } from './relay-quiet.js';

const dropped = (isHearing: boolean): DroppedWords => {
	const words = new DroppedWords();

	words.drop(isHearing, 0);

	return words;
};

describe('DroppedWords', () => {
	it('dropped mid-sentence → expected while they keep coming, then given up on', () => {
		const words = dropped(true);

		words.heard(HEARING_STALE_MS - 1);
		expect(words.isExpected(HEARING_STALE_MS + 1)).toBe(true);
		expect(words.isExpected(HEARING_STALE_MS * 2)).toBe(false);
	});

	it('nothing heard yet → a moment of grace; heard within it, they are the dropped ones', () => {
		const words = dropped(false);

		expect(words.isExpected(DROP_GRACE_MS)).toBe(false);
		words.heard(DROP_GRACE_MS - 1);
		expect(words.isExpected(DROP_GRACE_MS + 1)).toBe(true);
	});

	it('given up on, then new words → not brought back', () => {
		const words = dropped(true);

		words.heard(HEARING_STALE_MS);
		expect(words.isExpected(HEARING_STALE_MS)).toBe(false);
	});

	it.each([
		['nothing newer heard', [], true],
		['the same words heard again', ['show', 'me', 'the', 'admins'], true],
		['newer words', ['give', 'me', 'an', 'overview'], false],
	])('landed, then a call with %s', (_name, hearing, isFor) => {
		const words = dropped(true);

		expect(words.isCallFor(hearing)).toBe(false);
		words.land('Show me the admins.');
		expect(words.isExpected(1)).toBe(false);
		expect(words.isCallFor(hearing)).toBe(isFor);
		words.clear();
		expect(words.isCallFor(hearing)).toBe(false);
	});
});
