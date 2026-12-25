import { describe, expect, it } from 'bun:test';
import { MAX_DICTATION_CHARS } from '../../shared/os-protocol.js';
import { type Dictation, dictationStep, isTooMuch, piecesOf } from './dictation.js';

const over = (pieces: string[] = [], words: Partial<Dictation['words']> = {}): Dictation => ({
	paneId: 'p1',
	actionId: 'send',
	field: 'text',
	pieces,
	words: { start: 'input', send: 'send', cancel: 'cancel', ...words },
});

describe('dictationStep', () => {
	it.each([
		['The build is green.', [], { kind: 'append', piece: 'The build is green.' }],
		['Send.', [], { kind: 'send' }],
		['uh, cancel', [], { kind: 'cancel' }],
		['Undo that.', [], { kind: 'undo' }],
		['The build is green. Send.', [4], { kind: 'append_then_send', piece: 'The build is green.' }],
		['The build is green. Cancel.', [4], { kind: 'cancel' }],
		['The build is green. Undo that.', [4], { kind: 'ignore' }],
		['Draft it and send', [], { kind: 'append', piece: 'Draft it and send' }],
		[' … ', [], { kind: 'ignore' }],
	] as const)('"%s", pauses %j → %j', (heard, pauses, step) => {
		expect(dictationStep(over(), heard, [...pauses])).toEqual(step);
	});

	it('the action’s own words → its commands; the usual ones are text', () => {
		const own = over([], { send: 'post it', cancel: 'never mind' });

		expect(dictationStep(own, 'Post it.')).toEqual({ kind: 'send' });
		expect(dictationStep(own, 'never mind')).toEqual({ kind: 'cancel' });
		expect(dictationStep(own, 'send')).toEqual({ kind: 'append', piece: 'send' });
	});

	it('no room left → left out whole, and not sent without it', () => {
		const full = over(['x'.repeat(MAX_DICTATION_CHARS - 5)]);

		expect(dictationStep(full, 'four')).toEqual({ kind: 'append', piece: 'four' });
		expect(dictationStep(full, 'fiver')).toEqual({ kind: 'ignore' });
		expect(dictationStep(full, 'fiver send', [1])).toEqual({ kind: 'ignore' });
		expect(isTooMuch(full, 'four')).toBe(false);
		expect(isTooMuch(full, 'fiver')).toBe(true);
	});
});

describe('piecesOf', () => {
	it('an edited box → one piece; an empty one → none', () => {
		expect(piecesOf(' a b ')).toEqual(['a b']);
		expect(piecesOf('  ')).toEqual([]);
	});
});
