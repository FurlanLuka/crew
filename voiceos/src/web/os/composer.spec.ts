import { describe, expect, it } from 'bun:test';
import {
	drafts,
	listDrafts,
	noteOnItsWay,
	isDictatingHere,
	keepWords,
	liveWordsOf,
	noteSent,
	fillBox,
	onBox,
	onSent,
	openDraft,
	placeholderOf,
	takenAfter,
	takeFocusFor,
	takesSpeech,
} from './composer.js';
import type { ApiSession } from '../../api/schema.js';
import { permission, session, summary } from './spec-fixtures.js';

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
			'desktop, voice on → just talk, "dictation" to write first',
			false,
			false,
			true,
			true,
			'What you say goes to store-front/main · say “dictation” to write it first',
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
		[
			'phone, voice on → the same, short',
			true,
			false,
			true,
			true,
			'Talk to send, or say “dictation”',
		],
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
	])('%s', (_name, isSmall, isDictating, canDictate, isListening, expected) => {
		expect(
			placeholderOf({
				title: 'store-front/main',
				isSmall,
				isDictating,
				canDictate,
				isListening,
				isPaused: false,
				isDirect: true,
			}),
		).toBe(expected);
	});

	it.each([
		['desktop', false, 'Message store-front/main · not listening, say “listen” to talk'],
		['phone', true, 'Not listening · say “listen”'],
	])('%s, told to stop listening → how to go on', (_name, isSmall, expected) => {
		expect(
			placeholderOf({
				title: 'store-front/main',
				isSmall,
				isDictating: false,
				canDictate: true,
				isListening: true,
				isPaused: true,
				isDirect: true,
			}),
		).toBe(expected);
	});

	it.each([
		['desktop', false, 'Say “dictation” to start a message · “send” to send'],
		['phone', true, 'Say “dictation”, then “send”'],
	])('%s, a session that takes no speech → only the dictation', (_name, isSmall, expected) => {
		expect(
			placeholderOf({
				title: 'store-front/main',
				isSmall,
				isDictating: false,
				canDictate: true,
				isListening: true,
				isPaused: false,
				isDirect: false,
			}),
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

		noteSent('store-front/main', 'run the tests');
		stop();
		noteSent('signals/wrk1', 'run the tests');
		expect(heard).toEqual(['store-front/main']);
	});
});

describe('takesSpeech', () => {
	const session = { ...summary('store-front/main'), asks: [] };

	it.each([
		['an active session with nothing open → yes', session, true],
		[
			'a task, never active → yes',
			{ ...summary('store-front/main#3'), asks: [], isActive: false },
			true,
		],
		['one waiting on an answer → no', { ...session, asks: [permission] }, false],
		['an inactive one → no', { ...session, isActive: false }, false],
	])('%s', (_name, given, expected) => {
		expect(takesSpeech(given)).toBe(expected);
	});
});

describe('keepWords', () => {
	it('its box on screen → handed to it, the draft untouched', () => {
		const kept: string[] = [];
		const stop = onBox('store-front/main', {
			keep: (words) => void kept.push(words),
			fill: () => undefined,
		});

		keepWords('store-front/main', 'run the tests');
		stop();

		expect(kept).toEqual(['run the tests']);
		expect(drafts.has('store-front/main')).toBe(false);
	});

	it('only another box on screen → added to its own draft', () => {
		const stop = onBox('signals/main', { keep: () => undefined, fill: () => undefined });

		keepWords('store-api/main', 'run the tests');
		keepWords('store-api/main', 'and push');
		stop();

		expect(drafts.get('store-api/main')).toBe('run the tests\nand push');
		drafts.delete('store-api/main');
	});
});

describe('fillBox', () => {
	const REF = 'setup';

	const clear = () => {
		drafts.delete(REF);
		takeFocusFor(REF);
	};

	it('its box not open → its draft, and the box is told to take the cursor, once', () => {
		fillBox(REF, 'Add a repo: ', true);

		expect(drafts.get(REF)).toBe('Add a repo: ');
		expect([takeFocusFor(REF), takeFocusFor(REF)]).toEqual([true, false]);
		clear();
	});

	it("another row's words → in place of the last row's, untouched since", () => {
		fillBox(REF, 'Add a repo: ', false);
		fillBox(REF, 'Rename store-front/main to ', false);

		expect(drafts.get(REF)).toBe('Rename store-front/main to ');
		clear();
	});

	it("the developer's own words in the box → kept, the row's under them", () => {
		drafts.set(REF, 'please');
		fillBox(REF, 'Add a repo: ', false);

		expect(drafts.get(REF)).toBe('please\nAdd a repo: ');
		clear();
	});

	it("a second row's words → in place of the first's, the developer's own kept", () => {
		drafts.set(REF, 'please use the staging branch');
		fillBox(REF, 'Add a repo: ', false);
		fillBox(REF, 'Rename store-front/main to ', false);

		expect(drafts.get(REF)).toBe('please use the staging branch\nRename store-front/main to ');
		clear();
	});

	it('its box on screen → handed the whole text', () => {
		const shown: string[] = [];
		const stop = onBox(REF, { keep: () => undefined, fill: (text) => void shown.push(text) });

		fillBox(REF, 'Add a repo: ', true);
		stop();

		expect(shown).toEqual(['Add a repo: ']);
		clear();
	});
});

describe('words sent and not answered yet', () => {
	const REF = 'store-front/main';
	const said = (text: string): ApiSession['stream'] => ({
		items: [{ id: 'i1', at: 1, kind: 'user', text }],
		before: null,
	});

	it('marked while on their way; refused → plain again a moment later, unless sent again', async () => {
		const isMarked = () => listDrafts().find(({ ref }) => ref === REF)?.isMaybeSent;

		drafts.set(REF, 'run the tests');
		expect(isMarked()).toBe(false);

		const settle = noteOnItsWay(REF, 'run the tests');

		settle();
		expect(isMarked()).toBe(true);
		const settleAgain = noteOnItsWay(REF, 'run the tests');

		await Bun.sleep(600);
		expect(isMarked()).toBe(true);

		settleAgain();
		await Bun.sleep(600);
		expect(isMarked()).toBe(false);
		drafts.delete(REF);
	});

	it.each<[string, Partial<ApiSession>, string]>([
		['said in the session', { stream: said('run the tests') }, ''],
		['queued there', { queue: [{ id: 'q1', text: 'run the tests', at: 1 }] }, ''],
		['not there', { stream: said('something else') }, 'run the tests'],
	])('%s → the box opens with %p left', (_name, overrides, left) => {
		drafts.set(REF, 'run the tests');
		noteOnItsWay(REF, 'run the tests');
		expect(openDraft(session({ ref: REF, ...overrides }))).toBe(left);
		drafts.delete(REF);
	});

	it('typed on since, or never sent → left as they are, whatever the session last heard', () => {
		drafts.set(REF, 'run the tests, then push');
		expect(openDraft(session({ ref: REF, stream: said('run the tests, then push') }))).toBe(
			'run the tests, then push',
		);
		drafts.delete(REF);
	});
});
