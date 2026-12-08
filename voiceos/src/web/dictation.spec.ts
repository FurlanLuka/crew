import { describe, expect, it } from 'bun:test';
import {
	appendDictation,
	formatElapsed,
	readDictatingField,
	readDictationScreen,
} from './dictation.js';

describe('appendDictation', () => {
	it('an empty box → the words exactly as heard', () =>
		expect(appendDictation('', 'Ship it,  then tell me')).toBe('Ship it,  then tell me'));

	it('typed text first → the words after it, one space between', () => {
		expect(appendDictation('Also:', 'run the tests')).toBe('Also: run the tests');
		expect(appendDictation('Also:  \n', 'run the tests')).toBe('Also: run the tests');
	});

	it('only blanks typed → the words alone', () =>
		expect(appendDictation('  ', 'run the tests')).toBe('run the tests'));

	it('nothing heard → the box exactly as typed', () => {
		expect(appendDictation('Also:  ', '')).toBe('Also:  ');
		expect(appendDictation('', '')).toBe('');
	});
});

describe('readDictatingField', () => {
	it('live words show after what is typed; none yet → the typed text', () => {
		expect(readDictatingField('Also:', 'run the')).toBe('Also: run the');
		expect(readDictatingField('Also:', null)).toBe('Also:');
	});
});

describe('formatElapsed', () => {
	it('minutes and seconds', () => {
		expect(formatElapsed(0)).toBe('0:00');
		expect(formatElapsed(75_400)).toBe('1:15');
	});
});

describe('readDictationScreen', () => {
	it('another session → another screen; the same one opened from Active → the same', () => {
		const store = readDictationScreen({ kind: 'session', ref: 'store-front/main' });

		expect(readDictationScreen({ kind: 'session', ref: 'checkout-api/main' })).not.toBe(store);
		expect(readDictationScreen({ kind: 'session', ref: 'store-front/main', from: 'active' })).toBe(
			store,
		);
		expect(readDictationScreen({ kind: 'active' })).not.toBe(store);
	});
});
