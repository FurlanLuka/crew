import { describe, expect, it } from 'bun:test';
import { MAX_DICTATION_CHARS } from '../../../shared/os-protocol.js';
import {
	type DictationDraft,
	draftOver,
	dueOf,
	isDraftTooLong,
	onServerText,
	sentAs,
	typed,
	unsent,
} from './dictation-draft.js';

/** Typed, then sent once it held still. */
const sendTyped = (draft: DictationDraft, text: string): DictationDraft => {
	const next = typed(draft, text);

	return sentAs(next, dueOf(next) ?? '');
};

const EMPTY = draftOver('');

describe('dictation draft', () => {
	it('typed → due once, trimmed, until it is typed over again', () => {
		expect(dueOf(EMPTY)).toBeNull();
		expect(dueOf(typed(EMPTY, 'red '))).toBe('red');
		expect(dueOf(sendTyped(EMPTY, 'red '))).toBeNull();
		expect(dueOf(typed(sendTyped(EMPTY, 'red '), 'green'))).toBe('green');
	});

	it('typed back to what the server holds → nothing to send', () => {
		expect(dueOf(typed(draftOver('red'), 'red'))).toBeNull();
	});

	it('over what a dictation holds → kept in the box, never due; a space at the end does not count', () => {
		const long = typed(EMPTY, 'x'.repeat(MAX_DICTATION_CHARS + 1));

		expect(isDraftTooLong(long)).toBe(true);
		expect(dueOf(long)).toBeNull();
		expect(dueOf(typed(EMPTY, `${'x'.repeat(MAX_DICTATION_CHARS)} `))).toHaveLength(
			MAX_DICTATION_CHARS,
		);
	});

	it('its own text comes back → the typed one stays, last space and all', () => {
		expect(onServerText(sendTyped(EMPTY, 'red '), 'red').text).toBe('red ');
	});

	it('an older text comes back late → what was typed since stays, and so it does after its own', () => {
		const both = sendTyped(sendTyped(EMPTY, 'the build'), 'the build is red');
		const late = onServerText(both, 'the build');

		expect(late.text).toBe('the build is red');
		expect(onServerText(late, 'the build is red').text).toBe('the build is red');
	});

	it.each([
		['after the draft came back', onServerText(sendTyped(EMPTY, 'red'), 'red')],
		['before it did, both in one step', sendTyped(EMPTY, 'red')],
	])('words said %s → the server’s text shows', (_name, draft) => {
		expect(onServerText(draft, 'red Ship it.')).toEqual(draftOver('red Ship it.'));
	});

	it('words said while something typed is still to go → added to it, and it is due', () => {
		const draft = onServerText(typed(draftOver('red'), 'green'), 'red Ship it.');

		expect(draft.text).toBe('green Ship it.');
		expect(dueOf(draft)).toBe('green Ship it.');
	});

	it('words said just before a sent edit lands → not lost under it', () => {
		const crossed = onServerText(sendTyped(draftOver('red'), 'green'), 'red Ship it.');
		const landed = onServerText(crossed, 'green');

		expect(landed.text).toBe('green Ship it.');
		expect(dueOf(landed)).toBe('green Ship it.');
	});

	it('words said over an edit too long to send → in the box with it', () => {
		const long = 'x'.repeat(MAX_DICTATION_CHARS + 1);

		expect(onServerText(typed(draftOver('old'), long), 'old Ship it.').text).toBe(
			`${long} Ship it.`,
		);
	});

	it('a piece taken back while something typed is still to go → what is typed stays', () => {
		expect(onServerText(typed(draftOver('red Ship it.'), 'green'), 'red').text).toBe('green');
	});

	it('the connection went before it came back → due again', () => {
		const again = unsent(sendTyped(EMPTY, 'red'));

		expect(dueOf(again)).toBe('red');
		expect(dueOf(sentAs(again, 'red'))).toBeNull();
	});

	it('the connection went, but it had arrived → not sent again over what was said since', () => {
		const lost = unsent(sendTyped(EMPTY, 'red'));

		expect(dueOf(onServerText(lost, 'red'))).toBeNull();
		expect(onServerText(lost, 'red Ship it.')).toEqual(draftOver('red Ship it.'));
	});
});
