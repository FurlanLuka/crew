import { describe, expect, it } from 'bun:test';
import { endsInQuestion, stripTags } from './spoken.js';

describe('stripTags and endsInQuestion', () => {
	it('stripTags → the words alone', () => {
		expect(stripTags('That is funny. [laughs] Okay.')).toBe('That is funny. Okay.');
		expect(stripTags('[sighs] It failed again [pause].')).toBe('It failed again.');
		expect(stripTags('Keep [x] as it is.')).toBe('Keep [x] as it is.');
	});

	it('a question with a trailing tag → still a question', () => {
		expect(endsInQuestion('Should I push it? [curious]')).toBe(true);
		expect(endsInQuestion('Pushed. [relieved]')).toBe(false);
	});

	it('a question mark inside closing quotes → still a question', () => {
		expect(endsInQuestion('It asks "which one?"')).toBe(true);
		expect(endsInQuestion('It asks “which one?”')).toBe(true);
	});
});
