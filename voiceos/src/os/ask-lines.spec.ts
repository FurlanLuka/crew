import { describe, expect, it } from 'bun:test';
import { refOfNewsId } from '../shared/os-tools.js';
import type { PendingAsk, Question, State } from '../shared/protocol.js';
import { createInitialState } from '../state/reducer.js';
import { listNewAskLines, readAskLine } from './ask-lines.js';

const REF = 'store-front/main';
const base = { id: 'a1', ref: REF, at: 0 };

const stateWith = (...asks: PendingAsk[]): State => ({ ...createInitialState(), asks });

const questionOf = (question: string, labels: string[] = []): Question => ({
	question,
	options: labels.map((label) => ({ label, description: '' })),
	multiSelect: false,
});

const questions = (
	list: Question[],
	answers: Record<string, string> = {},
): Extract<PendingAsk, { kind: 'question' }> => ({
	...base,
	kind: 'question',
	input: {},
	questions: list,
	answers,
});

const permission = (more: { id?: string; ref?: string; toolName?: string } = {}): PendingAsk => ({
	...base,
	kind: 'permission',
	toolName: 'Bash',
	summary: 'run curl -H "Authorization: Bearer abc123" api.internal',
	input: {},
	suggestions: [],
	...more,
});

const newLines = (before: State, state: State) =>
	listNewAskLines({ before, state, boot: 'b1' }).map((line) => line.text);

describe('readAskLine', () => {
	it.each<[string, PendingAsk, string | undefined]>([
		[
			'a question → with its choices',
			questions([questionOf('Which branch?', ['main', 'dev', 'new'])]),
			'Which branch? main, dev or new.',
		],
		[
			'line breaks and marks → said all the same',
			questions([questionOf('Tests pass.\nMerge #12?', ['**Yes**', 'No'])]),
			'Tests pass. Merge 12? Yes or No.',
		],
		['no choices → the question alone', questions([questionOf('Which branch?')]), 'Which branch?'],
		[
			'choices speech would drop → said to be on screen, never left out',
			questions([questionOf('Which one goes?', ['src/a.ts', 'main'])]),
			'Which one goes? The choices are on screen.',
		],
		[
			'a question speech would cut → on screen',
			questions([questionOf('Delete src/totals/cart.ts?', ['Yes', 'No'])]),
			'I have a question for you. It is on screen.',
		],
		[
			'a command → its kind, never its words',
			permission(),
			'May I run a command? The details are on screen.',
		],
		[
			'a tool with no words of its own → a tool',
			permission({ toolName: 'mcp__x__y' }),
			'May I use a tool? The details are on screen.',
		],
		[
			'a plan → asks for approval',
			{ ...base, kind: 'plan', input: {}, plan: '# Plan' },
			'The plan is ready, on screen. Do you approve it?',
		],
		[
			'a held command → nothing: the developer just gave it',
			{ ...base, kind: 'command', command: 'clear', text: '/clear' },
			undefined,
		],
	])('%s', (_name, ask, text) => expect(readAskLine(stateWith(ask), REF, 'b1')?.text).toBe(text));

	it("the Crew session's → asked like any other; a remote's setup session's → nothing", () => {
		const read = (ref: string) => readAskLine(stateWith(permission({ ref })), ref, 'b1');

		expect(read('setup')).not.toBeNull();
		expect(read('vm1:setup')).toBeNull();
	});

	it("a remote's ask → the page reads its session back from the news id", () => {
		const ref = 'vm1:store-front/main';
		const line = readAskLine(stateWith(permission({ ref, id: 'vm1:ask-9' })), ref, 'b1');

		expect(refOfNewsId(line?.id ?? '')).toBe(ref);
	});
});

describe('listNewAskLines', () => {
	it('two open at once → the one on screen; the other once that is answered', () => {
		const [first, second] = [permission(), permission({ id: 'a2', toolName: 'Edit' })];

		expect(newLines(stateWith(first), stateWith(first, second))).toEqual([]);
		expect(newLines(stateWith(first, second), stateWith(second))).toEqual([
			'May I change a file? The details are on screen.',
		]);
	});

	it('a secret wanted of it is on screen → its own ask waits, and is said once that is gone', () => {
		const secret: PendingAsk = {
			id: 's1',
			ref: 'signals/main',
			at: 0,
			kind: 'secret',
			to: REF,
			fromLabel: 'signals/main',
			toLabel: REF,
			what: 'STRIPE_KEY',
			requestId: 'r1',
		};

		expect(newLines(stateWith(secret), stateWith(secret, permission()))).toEqual([]);
		expect(newLines(stateWith(secret, permission()), stateWith(permission()))).toHaveLength(1);
	});

	it('several questions in one → each when it is its turn', () => {
		const list = [questionOf('Which branch?'), questionOf('Push it?')];
		const opened = stateWith(questions(list));

		expect(newLines(stateWith(), opened)).toEqual(['Which branch?']);
		expect(newLines(opened, stateWith(questions(list, { 'Which branch?': 'main' })))).toEqual([
			'Push it?',
		]);
	});

	it('several sessions at once, as a reconnect brings them → one each', () =>
		expect(
			newLines(stateWith(), stateWith(permission(), permission({ id: 'a2', ref: 'signals/main' }))),
		).toHaveLength(2));

	it('answered, or nothing changed → nothing', () => {
		const state = stateWith(permission());

		expect(newLines(state, stateWith())).toEqual([]);
		expect(newLines(state, state)).toEqual([]);
	});
});
