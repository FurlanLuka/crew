import { describe, expect, it } from 'bun:test';
import type { ActionSpec } from '../../shared/os-protocol.js';
import { action } from '../test-support.js';
import {
	type EarlyBlocker,
	type EarlyBlockers,
	earlyBlockerOf,
	endsLikeASentence,
	isSameRequest,
	isStartOfRequest,
	verdictOf,
} from './early-turn.js';

const READY: EarlyBlockers = {
	not_settled: false,
	already_tried: false,
	finished_words: false,
	dictating: false,
	opens_dictation: false,
	pending: false,
	ask_standing: false,
	turn_in_flight: false,
	muted: false,
};

describe('verdictOf', () => {
	const own = { text: { type: 'text', verbatim: true } } as const;

	it.each([
		['a view', {}, 'view', 0.9, 'act_now'],
		['a view at the bar', {}, 'view', 0.85, 'act_now'],
		['a view just under it', {}, 'view', 0.84, 'keep'],
		['a view that confirms', { confirm: 'Sure?' }, 'view', 0.99, 'keep'],
		['a destructive view', { destructive: true }, 'view', 0.99, 'keep'],
		["a view taking the person's words", { params: own }, 'view', 0.99, 'keep'],
		['a mutation', {}, 'mutation', 0.99, 'keep'],
		['a tool not in the manifest', {}, null, 0.99, 'keep'],
	] as const)('%s → %s', (_name, extra, kind, confidence, verdict) => {
		const spec = action(extra as Partial<ActionSpec>);
		const candidate = {
			kind: 'action',
			key: 'root.open',
			label: spec.label,
			action: spec,
			paneId: null,
			resultId: null,
		} as const;

		expect(verdictOf({ candidate, kind, confidence })).toBe(verdict);
	});

	it('going to another group → kept, never run early', () => {
		const candidate = { kind: 'focus', key: 'focus.g2', label: 'Teams', groupId: 'g2' } as const;

		expect(verdictOf({ candidate, kind: null, confidence: 1 })).toBe('keep');
	});
});

describe('earlyBlockerOf', () => {
	it('nothing in the way → null', () => expect(earlyBlockerOf(READY)).toBeNull());

	it.each(Object.keys(READY) as EarlyBlocker[])('%s → named', (name) =>
		expect(earlyBlockerOf({ ...READY, [name]: true })).toBe(name),
	);
});

describe('endsLikeASentence', () => {
	it.each([
		['Show me the admins.', true],
		['Who is the second one? ', true],
		['Open it!', true],
		['Show me the', false],
		['', false],
		['Show me the admins,', false],
	])('"%s" → %p', (text, ends) => expect(endsLikeASentence(text)).toBe(ends));
});

describe('isStartOfRequest', () => {
	it.each([
		['Close task', true],
		['Okay, close task 4', true],
		['Close task 4 please', true],
		['Close task 45', false],
		['and then', false],
		['Okay', false],
		['', false],
	])('"%s" of "close task 4" → %p', (heard, starts) =>
		expect(isStartOfRequest(heard, 'close task 4')).toBe(starts),
	);
});

describe('isSameRequest', () => {
	it.each([
		['Show me the admins.', 'show me the admins', true],
		['Show me the admins.', 'Show me the admins in sales.', false],
		['', '', false],
	])('"%s" and "%s" → %p', (a, b, same) => expect(isSameRequest(a, b)).toBe(same));
});
