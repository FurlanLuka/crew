import type { TurnCaption } from '@furlanluka/gen-ui-react/session-client';
import { describe, expect, it } from 'bun:test';
import { takenOf, turnLineOf } from './turn-line.js';

const turn = (patch: Partial<TurnCaption>): TurnCaption => ({
	phase: 'idle',
	heard: '',
	reply: '',
	via: 'transcript',
	call: '',
	...patch,
});

const line = (patch: Partial<TurnCaption>, taken = '', isDictating = false) =>
	turnLineOf({ turn: turn(patch), taken, isDictating });

describe('turnLineOf', () => {
	it('listening with new words → the words, live', () => {
		expect(line({ phase: 'listening', heard: ' open the ' })).toEqual({
			kind: 'listening',
			heard: 'open the',
		});
	});

	it('listening with the words just taken, or none → nothing', () => {
		expect(line({ phase: 'listening', heard: 'open tasks' }, 'open tasks')).toBeNull();
		expect(line({ phase: 'listening', heard: '' })).toBeNull();
	});

	it('thinking → the words heard; no words → no words', () => {
		expect(line({ phase: 'thinking', heard: 'open tasks' })).toEqual({
			kind: 'thinking',
			via: 'transcript',
			heard: 'open tasks',
		});
		expect(line({ phase: 'thinking', via: 'typed' })).toEqual({
			kind: 'thinking',
			via: 'typed',
			heard: '',
		});
	});

	it('answered → heard and the reply', () => {
		expect(line({ phase: 'speaking', heard: 'open tasks', reply: 'All tasks.' })).toEqual({
			kind: 'answered',
			via: 'transcript',
			heard: 'open tasks',
			reply: 'All tasks.',
		});
	});

	it('idle with no reply → nothing', () => {
		expect(line({ heard: 'open tasks' })).toBeNull();
	});

	it('a plain click → nothing; a refused one → its reply, without the label as words', () => {
		expect(line({ via: 'click', heard: 'send', reply: 'Sent.' })).toBeNull();
		expect(
			line({ via: 'click', heard: 'send', reply: 'What should it say?', call: 'MISSING_VALUE' }),
		).toEqual({ kind: 'answered', via: 'click', heard: '', reply: 'What should it say?' });
	});

	it('during a dictation → nothing: the box shows its words', () => {
		expect(line({ phase: 'listening', heard: 'fix the cart' }, '', true)).toBeNull();
		expect(line({ heard: 'x', reply: 'y' }, '', true)).toBeNull();
	});
});

describe('takenOf', () => {
	it('a turn past listening took its words', () => {
		expect(takenOf('', turn({ phase: 'thinking', heard: ' open tasks ' }))).toBe('open tasks');
	});

	it('the same words heard again stay taken; other words start a new utterance', () => {
		expect(takenOf('open tasks', turn({ phase: 'listening', heard: 'open tasks' }))).toBe(
			'open tasks',
		);
		expect(takenOf('open tasks', turn({ phase: 'listening', heard: 'open' }))).toBe('');
		expect(takenOf('open tasks', turn({ phase: 'listening', heard: '' }))).toBe('open tasks');
	});
});
