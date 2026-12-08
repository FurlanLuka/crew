import { describe, expect, it } from 'bun:test';
import {
	isDictatingHere,
	liveWordsOf,
	noteSent,
	onSent,
	placeholderOf,
	takenAfter,
} from './composer.js';

describe('placeholderOf', () => {
	it.each([
		[
			'desktop, voice off → the board’s whole hint',
			false,
			false,
			true,
			false,
			'Message store-front/main · Enter sends · the mic dictates word for word',
		],
		[
			'desktop, voice on → just talking dictates',
			false,
			false,
			true,
			true,
			'Message store-front/main · Enter sends · or just talk, it goes in here',
		],
		[
			'desktop, no mic to tap → no mic hint, voice or not',
			false,
			false,
			false,
			true,
			'Message store-front/main · Enter sends',
		],
		['phone → the short one', true, false, true, false, 'Message, or tap the mic'],
		['phone, voice on → just talk', true, false, true, true, 'Message, or just talk'],
		['phone, no mic to tap → Message', true, false, false, true, 'Message'],
		[
			'dictating → where the words go',
			false,
			true,
			true,
			true,
			'Just talk. Everything you say goes in here.',
		],
		[
			'dictating on a phone → the same',
			true,
			true,
			true,
			false,
			'Just talk. Everything you say goes in here.',
		],
	])('%s', (_name, isPhone, isDictating, canDictate, isListening, expected) => {
		expect(
			placeholderOf({ title: 'store-front/main', isPhone, isDictating, canDictate, isListening }),
		).toBe(expected);
	});
});

describe('isDictatingHere', () => {
	const capture = {
		paneId: 'p1',
		actionId: 'send',
		field: 'text',
		label: 'Send a message to store-front/main',
		text: '',
	};

	it.each([
		['this pane’s send → yes', capture, 'p1', true],
		['another pane’s → no', capture, 'p2', false],
		['another action of this pane → no', { ...capture, actionId: 'deny' }, 'p1', false],
		['nothing dictated → no', null, 'p1', false],
	])('%s', (_name, given, paneId, expected) => {
		expect(isDictatingHere(given, paneId)).toBe(expected);
	});
});

describe('liveWordsOf', () => {
	it.each([
		['words not taken yet → shown', ' Then the', 'Run the tests.', 'Then the'],
		['the last utterance said again once taken → none', 'Then lint.', 'Then lint.', ''],
		['a command said again once taken → none', 'Undo that.', 'Undo that.', ''],
		['nothing heard → none', '', 'Run the tests.', ''],
	])('%s', (_name, hearing, lastTaken, expected) => {
		expect(liveWordsOf(hearing, lastTaken)).toBe(expected);
	});
});

describe('takenAfter', () => {
	it.each([
		['its echo heard → still the last taken', 'Run the tests.', 'Run the tests.', 'Run the tests.'],
		['nothing heard → still the last taken', 'Run the tests.', '', 'Run the tests.'],
		['other words heard → none: the same said again shows', 'Run the tests.', 'Run', ''],
	])('%s', (_name, lastTaken, hearing, expected) => {
		expect(takenAfter(lastTaken, hearing)).toBe(expected);
	});

	it('a repeated utterance: echo hidden, then its words heard anew show', () => {
		let taken = 'run the tests';

		taken = takenAfter(taken, 'run the tests');
		expect(liveWordsOf('run the tests', taken)).toBe('');
		taken = takenAfter(taken, 'run');
		taken = takenAfter(taken, 'run the tests');
		expect(liveWordsOf('run the tests', taken)).toBe('run the tests');
	});
});

describe('noteSent', () => {
	it('every box listening hears the ref; one that stopped listening hears nothing', () => {
		const heard: string[] = [];
		const stop = onSent((ref) => heard.push(ref));

		noteSent('store-front/main');
		stop();
		noteSent('signals/wrk1');
		expect(heard).toEqual(['store-front/main']);
	});
});
