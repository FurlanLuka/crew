import { describe, expect, it } from 'bun:test';
import { cleanSpokenText, splitSentences } from './speech-text.js';
import { cleanSessionLine } from './turn.js';

describe('splitSentences', () => {
	it.each([
		['  ', []],
		['One.\nTwo.', ['One.', 'Two.']],
		['It is done. npm test passes', ['It is done.', 'npm test passes']],
		['Push it? npm test runs.', ['Push it?', 'npm test runs.']],
		['It runs at 9 a.m. Should I push it?', ['It runs at 9 a.m.', 'Should I push it?']],
		['1. Should I push? 2. Should I merge?', ['1. Should I push?', '2. Should I merge?']],
		['That was step 12. Should I push?', ['That was step 12.', 'Should I push?']],
		['Done in v2. Should I push?', ['Done in v2.', 'Should I push?']],
		['He asked "which one?" Then left.', ['He asked "which one?"', 'Then left.']],
	])('%j → %j', (text, sentences) => expect(splitSentences(text)).toEqual(sentences));

	it.each([
		'Should I use a cache, e.g. Redis?',
		'Deploy at 9 a.m. or at noon?',
		'Deploy at 9 a.m. Monday?',
		'Deploy to the U.S. East region?',
		'Should I merge PR no. 12?',
		'Should I ask Dr. Will Smith?',
		'Delete the caches (logs, etc.) and push?',
		'Drop the "Saved!" toast?',
	])('"%s" → one', (text) => expect(splitSentences(text)).toEqual([text]));
});

describe('cleanSpokenText', () => {
	it('an allowed tag → kept, lowercased', () =>
		expect(cleanSpokenText('That is funny. [Laughs] Okay, pushing it.')).toBe(
			'That is funny. [laughs] Okay, pushing it.',
		));

	it('an unknown [x] and SSML → removed whole; "a < b" survives', () => {
		expect(cleanSpokenText('Done. [whispers] It passed.')).toBe('Done. It passed.');
		expect(cleanSpokenText('Done.<break time="1s"/> It passed.')).toBe('Done. It passed.');
		expect(cleanSpokenText('Use a < b > c here.')).toBe('Use a < b c here.');
	});

	it('a markdown link → its words', () =>
		expect(cleanSpokenText('See [the retry plan](https://claude.ai/x) first.')).toBe(
			'See the retry plan first.',
		));

	it('inline code and URLs → gone', () =>
		expect(cleanSpokenText('Run `bun test` and see https://x.dev/a for more.')).toBe(
			'Run and see for more.',
		));

	it('a sentence end within the cap keeping half of it → cut there', () =>
		expect(cleanSpokenText('One two three. Four five six seven eight.', 6)).toBe('One two three.'));

	it('the last end within the cap keeps under half → extended to the next end', () =>
		expect(cleanSpokenText('One. Two three four five six seven. Eight nine.', 6)).toBe(
			'One. Two three four five six seven.',
		));

	it('"e.g." and "v2." are no sentence end; "?" and a closing quote are', () => {
		expect(cleanSpokenText('Use a flag, e.g. verbose mode on every run here', 6)).toBe(
			'Use a flag, e.g. verbose mode…',
		);
		expect(cleanSpokenText('We shipped v2. and then fixed the rest later on', 6)).toBe(
			'We shipped v2. and then fixed…',
		);
		expect(cleanSpokenText('Should I push "main?" It has the fix in it', 6)).toBe(
			'Should I push "main?"',
		);
	});

	it('"e.g." behind an opening bracket → no sentence end; bare list numbers neither', () => {
		expect(cleanSpokenText('Add a flag (e.g. verbose) on every run here', 6)).toBe(
			'Add a flag (e.g. verbose) on…',
		);
		expect(cleanSpokenText('Do this: run tests. 2. Push the branch.', 5)).toBe(
			'Do this: run tests.',
		);
	});
});

describe('cleanSessionLine', () => {
	const tenWords = 'The parser handles nested quotes and escaped brackets correctly now.';

	it('250 words → cut at the last sentence end within 200 words', () => {
		const line = `${tenWords} `.repeat(25).trim();

		expect(cleanSessionLine(line)).toBe(`${tenWords} `.repeat(20).trim());
		expect(cleanSessionLine(`Well, ${line}`)).toBe(`Well, ${`${tenWords} `.repeat(19).trim()}`);
	});

	it('250 words with no sentence end → the first 200 and "…"', () => {
		const words = Array.from({ length: 250 }, (_, index) => `w${index}`);

		expect(cleanSessionLine(words.join(' '))).toBe(`${words.slice(0, 200).join(' ')}…`);
	});
});
