import { describe, expect, it } from 'bun:test';
import type { ToolErrorCode } from '../../shared/os-protocol.js';
import type { RunToolOutcome } from './browser-link.js';
import {
	droppedPrefixOf,
	isUncertainWrite,
	midSentence,
	mutationVerdictOf,
	undoVerdictOf,
} from './session-rules.js';
import { action, mutation, view } from '../test-support.js';

const failed = (code: ToolErrorCode): RunToolOutcome => ({ ok: false, code, message: 'x', ms: 1 });
const ran = (result: ReturnType<typeof view>): RunToolOutcome => ({ ok: true, result, ms: 1 });
const done = ran(mutation({ status: 'done', speech: 'Done.' }));

describe('isUncertainWrite', () => {
	it.each([
		['TIMEOUT', true],
		['LINK_CLOSED', true],
		['LOAD_FAILED', false],
		['DEADLINE_PASSED', false],
		['UNKNOWN_TOOL', false],
	] as const)('%s → %p', (code, uncertain) => {
		expect(isUncertainWrite(code)).toBe(uncertain);
	});
});

describe('mutationVerdictOf', () => {
	it.each([
		['a timeout', failed('TIMEOUT'), { kind: 'uncertain' }],
		['the link closing', failed('LINK_CLOSED'), { kind: 'uncertain' }],
		['a 5xx', failed('LOAD_FAILED'), { kind: 'failed', code: 'LOAD_FAILED' }],
		[
			'out of time before sending',
			failed('DEADLINE_PASSED'),
			{ kind: 'failed', code: 'DEADLINE_PASSED' },
		],
		['a view instead of a mutation', ran(view()), { kind: 'wrong_kind' }],
		[
			'a conflict',
			ran(mutation({ status: 'conflict', speech: 'Changed since.' })),
			{ kind: 'conflict', speech: 'Changed since.' },
		],
		[
			'invalid input',
			ran(mutation({ status: 'invalid', speech: 'Email is taken.', errors: { email: 'Taken' } })),
			{ kind: 'invalid', speech: 'Email is taken.', errors: { email: 'Taken' } },
		],
		['done', done, { kind: 'done', result: { status: 'done', speech: 'Done.' } }],
	] as const)('%s → %j', (_name, out, verdict) => {
		expect(mutationVerdictOf(out)).toEqual(verdict);
	});
});

describe('undoVerdictOf', () => {
	it.each([
		['a timeout', failed('TIMEOUT'), 'uncertain'],
		['the link closing', failed('LINK_CLOSED'), 'uncertain'],
		['a 5xx', failed('LOAD_FAILED'), 'retry'],
		['the turn out of time', failed('DEADLINE_PASSED'), 'retry'],
		['an undo tool the browser lacks', failed('UNKNOWN_TOOL'), 'refused'],
		['a conflict', ran(mutation({ status: 'conflict', speech: 'No.' })), 'refused'],
		['invalid', ran(mutation({ status: 'invalid', speech: 'No.', errors: {} })), 'refused'],
		['a view instead of a mutation', ran(view()), 'refused'],
		['done', done, 'done'],
	] as const)('%s → %s', (_name, out, kind) => {
		expect(undoVerdictOf(out).kind).toBe(kind);
	});
});

describe('droppedPrefixOf', () => {
	const pending = (label: string) => ({
		id: 'c1',
		paneId: null,
		resultId: null,
		action: action({ label }),
		args: {},
		turnId: null,
	});

	it.each([
		['nothing dropped', null, ''],
		['a dropped confirmation', pending('Disable Kofi'), "Okay, I won't disable Kofi. "],
	] as const)('%s → %j', (_name, dropped, prefix) => {
		expect(droppedPrefixOf(dropped)).toBe(prefix);
	});

	it('a label mid-sentence → only its first letter lowered', () => {
		expect(midSentence('Send a Reset')).toBe('send a Reset');
	});
});
