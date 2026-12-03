import { describe, expect, it } from 'bun:test';
import { isDictatingHere, placeholderOf } from './composer.js';

describe('placeholderOf', () => {
	it.each([
		[
			'desktop → the board’s whole hint',
			false,
			false,
			'Message store-front/main · Enter sends · the mic dictates word for word',
		],
		['phone → the short one', true, false, 'Message, or tap the mic'],
		['dictating → where the words go', false, true, 'Just talk. Everything you say goes in here.'],
		['dictating on a phone → the same', true, true, 'Just talk. Everything you say goes in here.'],
	])('%s', (_name, isPhone, isDictating, expected) => {
		expect(placeholderOf({ title: 'store-front/main', isPhone, isDictating })).toBe(expected);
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
