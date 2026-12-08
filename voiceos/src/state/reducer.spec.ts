import { describe, expect, it } from 'bun:test';
import type { Input, PendingAsk, State, WorktreeInfo } from '../shared/protocol.js';
import {
	createInitialState,
	describeDroppedQueue,
	reduce,
	type Effect,
	type ReducerResult,
} from './reducer.js';

const worktree = (ref: string, overrides: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
	ref,
	label: ref,
	branch: 'main',
	cwd: `/work/${ref}`,
	dirs: [],
	isPinned: false,
	...overrides,
});

const run = (inputs: Input[], start: State = createInitialState()): ReducerResult => {
	// Steps through the inputs in turn, keeping the last input's effects.
	let state = start;
	let effects: Effect[] = [];

	for (const [index, input] of inputs.entries()) {
		const seq = state.seq + 1;
		const result = reduce(state, { seq, at: 1000 + index, id: `i${seq}`, input });

		state = result.state;
		effects = result.effects;
	}

	return { state, effects };
};

const suggestions = [
	{
		type: 'addRules',
		rules: [{ toolName: 'Bash', ruleContent: 'git push' }],
		behavior: 'allow',
		destination: 'localSettings',
	},
];

const permissionAsk = (id: string, ref = 'store/main'): PendingAsk => ({
	id,
	ref,
	at: 1,
	kind: 'permission',
	toolName: 'Bash',
	summary: 'run git push',
	input: { command: 'git push' },
	suggestions,
});

const idleSession = (): State =>
	run([
		{ type: 'worktrees', worktrees: [worktree('store/main'), worktree('store/wrk1')] },
		{ type: 'activate', ref: 'store/main' },
		{ type: 'session_started', ref: 'store/main' },
	]).state;

describe('send', () => {
	it('idle session → sent immediately, recorded in the stream', () => {
		const { state, effects } = run(
			[{ type: 'send', ref: 'store/main', text: 'run the tests' }],
			idleSession(),
		);

		expect(effects).toEqual([{ type: 'worker_send', ref: 'store/main', text: 'run the tests' }]);
		expect(state.sessions['store/main']?.status).toBe('running');
		expect(state.sessions['store/main']?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: 'run the tests',
		});
	});

	it('a note rides with the message to the worker, queued or not, and never into the stream', () => {
		const now = run(
			[{ type: 'send', ref: 'store/main', text: 'check the logs', note: '(Voice OS: api died.)' }],
			idleSession(),
		);
		expect(now.effects).toEqual([
			{
				type: 'worker_send',
				ref: 'store/main',
				text: 'check the logs',
				note: '(Voice OS: api died.)',
			},
		]);
		expect(now.state.sessions['store/main']?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: 'check the logs',
		});

		const later = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'check the logs', note: '(Voice OS: api died.)' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: 'done' },
			],
			idleSession(),
		);
		expect(later.effects).toContainEqual({
			type: 'worker_send',
			ref: 'store/main',
			text: 'check the logs',
			note: '(Voice OS: api died.)',
		});
	});

	it('running session → queued, nothing sent until the turn ends', () => {
		const { state, effects } = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'second' },
			],
			idleSession(),
		);

		expect(effects).toEqual([]);
		expect(state.sessions['store/main']?.queue.map((message) => message.text)).toEqual(['second']);
	});

	it('turn ends with a queue → next message sent, removed from the queue', () => {
		const { state, effects } = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'second' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0.01, text: 'done' },
			],
			idleSession(),
		);

		expect(effects).toContainEqual({ type: 'worker_send', ref: 'store/main', text: 'second' });
		expect(state.sessions['store/main']?.queue).toEqual([]);
		expect(state.sessions['store/main']?.status).toBe('running');
	});

	it('stopped session → worker started, message waits for session_started', () => {
		const base = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'activate', ref: 'store/main' },
			{ type: 'worker_exited', ref: 'store/main', error: null },
		]).state;
		const queued = run([{ type: 'send', ref: 'store/main', text: 'hello' }], base);

		expect(queued.effects).toEqual([{ type: 'worker_start', ref: 'store/main', mode: 'auto' }]);
		expect(queued.state.sessions['store/main']?.status).toBe('starting');

		const started = run([{ type: 'session_started', ref: 'store/main' }], queued.state);
		expect(started.effects).toEqual([{ type: 'worker_send', ref: 'store/main', text: 'hello' }]);
	});

	it('blank text → ignored', () => {
		expect(run([{ type: 'send', ref: 'store/main', text: '   ' }], idleSession()).effects).toEqual(
			[],
		);
	});

	it('unknown ref → ignored', () => {
		expect(run([{ type: 'send', ref: 'nope/x', text: 'hi' }], idleSession()).effects).toEqual([]);
	});
});

describe('interrupt', () => {
	it('stopped with queued words → the queue is dropped and the stream says how many', () => {
		const { state } = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'second' },
				{ type: 'send', ref: 'store/main', text: 'third' },
				{ type: 'interrupt', ref: 'store/main' },
			],
			idleSession(),
		);
		const session = state.sessions['store/main'];

		expect(session?.queue).toEqual([]);
		expect(session?.stream.at(-1)).toMatchObject({
			kind: 'notice',
			text: 'Stopped. 2 queued messages were dropped.',
		});
	});

	it('stopped with nothing queued → no notice', () => {
		const { state } = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'interrupt', ref: 'store/main' },
			],
			idleSession(),
		);

		expect(state.sessions['store/main']?.stream.some((item) => item.kind === 'notice')).toBe(false);
	});

	it('one queued message → said in the singular', () => {
		expect(describeDroppedQueue(1)).toBe('Stopped. 1 queued message was dropped.');
	});
});

describe('cancel_queued', () => {
	it('cancel of a message already sent → no-op, nothing else removed', () => {
		const sent = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'second' },
				{ type: 'send', ref: 'store/main', text: 'third' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: '' },
			],
			idleSession(),
		).state;
		const secondId = 'i5';
		const after = run(
			[{ type: 'cancel_queued', ref: 'store/main', queuedId: secondId }],
			sent,
		).state;

		expect(after.sessions['store/main']?.queue.map((message) => message.text)).toEqual(['third']);
	});

	it('double cancel → second is a no-op', () => {
		const queued = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'second' },
			],
			idleSession(),
		).state;
		const id = queued.sessions['store/main']?.queue[0]?.id ?? '';
		const once = run([{ type: 'cancel_queued', ref: 'store/main', queuedId: id }], queued).state;
		const twice = run([{ type: 'cancel_queued', ref: 'store/main', queuedId: id }], once).state;

		expect(twice.sessions['store/main']?.queue).toEqual([]);
	});
});

describe('asks', () => {
	const blocked = () => run([{ type: 'ask_opened', ask: permissionAsk('a1') }], idleSession());

	it('ask opened → session blocked, nothing to do but wait', () => {
		const { state, effects } = blocked();

		expect(state.sessions['store/main']?.status).toBe('blocked');
		expect(effects).toEqual([]);
	});

	it('allow → resolves with the original input, session unblocked', () => {
		const { state, effects } = run(
			[{ type: 'answer_permission', askId: 'a1', decision: 'allow' }],
			blocked().state,
		);

		expect(effects).toEqual([
			{
				type: 'resolve_ask',
				ref: 'store/main',
				askId: 'a1',
				result: { behavior: 'allow', updatedInput: { command: 'git push' } },
			},
		]);
		expect(state.asks).toEqual([]);
		expect(state.sessions['store/main']?.status).toBe('running');
	});

	it('always → carries the suggested allow-rules', () => {
		const { effects } = run(
			[{ type: 'answer_permission', askId: 'a1', decision: 'always' }],
			blocked().state,
		);

		expect(effects[0]).toMatchObject({
			result: { behavior: 'allow', updatedPermissions: suggestions },
		});
	});

	it('deny with a reason → the reason reaches Claude', () => {
		const { effects } = run(
			[{ type: 'answer_permission', askId: 'a1', decision: 'deny', message: 'use a new branch' }],
			blocked().state,
		);

		expect(effects[0]).toMatchObject({ result: { behavior: 'deny', message: 'use a new branch' } });
	});

	it('two tabs answer → first wins, second is a no-op', () => {
		const first = run(
			[{ type: 'answer_permission', askId: 'a1', decision: 'allow' }],
			blocked().state,
		);
		const second = run([{ type: 'answer_permission', askId: 'a1', decision: 'deny' }], first.state);

		expect(second.effects).toEqual([]);
	});

	it('answer after interrupt → no-op; the interrupt already denied it', () => {
		const interrupted = run([{ type: 'interrupt', ref: 'store/main' }], blocked().state);
		expect(interrupted.effects).toContainEqual({
			type: 'resolve_ask',
			ref: 'store/main',
			askId: 'a1',
			result: { behavior: 'deny', message: 'The user interrupted.' },
		});
		expect(interrupted.effects).toContainEqual({ type: 'worker_interrupt', ref: 'store/main' });

		const late = run(
			[{ type: 'answer_permission', askId: 'a1', decision: 'allow' }],
			interrupted.state,
		);
		expect(late.effects).toEqual([]);
	});

	it('deactivated while blocked → pending ask denied, worker stopped, queue cleared', () => {
		const { state, effects } = run([{ type: 'deactivate', ref: 'store/main' }], blocked().state);

		expect(effects).toEqual([
			{
				type: 'resolve_ask',
				ref: 'store/main',
				askId: 'a1',
				result: { behavior: 'deny', message: 'The session was stopped.' },
			},
			{ type: 'worker_stop', ref: 'store/main' },
		]);
		expect(state.asks).toEqual([]);
		expect(state.sessions['store/main']?.status).toBe('stopped');
	});

	it('question → answers merged into the tool input', () => {
		const ask: PendingAsk = {
			id: 'q1',
			ref: 'store/main',
			at: 1,
			kind: 'question',
			input: { questions: [{ question: 'Which table?', options: [] }] },
			questions: [
				{
					question: 'Which table?',
					options: [{ label: 'New' }, { label: 'Reuse' }],
					multiSelect: false,
				},
			],
		};
		const { effects } = run(
			[
				{ type: 'ask_opened', ask },
				{ type: 'answer_question', askId: 'q1', answers: { 'Which table?': 'Reuse' } },
			],
			idleSession(),
		);

		expect(effects[0]).toMatchObject({
			result: { behavior: 'allow', updatedInput: { answers: { 'Which table?': 'Reuse' } } },
		});
	});

	it('question declined (the X) → the ask closes, Claude is denied with why', () => {
		const ask: PendingAsk = {
			id: 'q1',
			ref: 'store/main',
			at: 1,
			kind: 'question',
			input: {},
			questions: [{ question: 'Which table?', options: [{ label: 'New' }], multiSelect: false }],
		};
		const opened = run([{ type: 'ask_opened', ask }], idleSession()).state;
		const { state, effects } = run([{ type: 'decline_question', askId: 'q1' }], opened);

		expect(effects).toEqual([
			{
				type: 'resolve_ask',
				ref: 'store/main',
				askId: 'q1',
				result: { behavior: 'deny', message: 'The developer declined to answer this question.' },
			},
		]);
		expect(state.asks).toEqual([]);
		expect(state.sessions['store/main']?.status).not.toBe('blocked');
	});

	it('decline of an ask that is gone, or is not a question → nothing happens', () => {
		const plan: PendingAsk = {
			id: 'p1',
			ref: 'store/main',
			at: 1,
			kind: 'plan',
			input: { plan: 'x' },
			plan: 'x',
		};
		const opened = run([{ type: 'ask_opened', ask: plan }], idleSession()).state;

		for (const askId of ['nope', 'p1']) {
			const { state, effects } = run([{ type: 'decline_question', askId }], opened);

			expect(effects).toEqual([]);
			expect(state.asks).toEqual(opened.asks);
		}
	});

	it('plan rejected → deny carries the requested change', () => {
		const ask: PendingAsk = {
			id: 'p1',
			ref: 'store/main',
			at: 1,
			kind: 'plan',
			input: { plan: 'x' },
			plan: 'x',
		};
		const { effects } = run(
			[
				{ type: 'ask_opened', ask },
				{ type: 'answer_plan', askId: 'p1', isApproved: false, message: 'skip step 3' },
			],
			idleSession(),
		);

		expect(effects[0]).toMatchObject({ result: { behavior: 'deny', message: 'skip step 3' } });
	});

	it('words sent while a question is open → they answer it (free text), nothing queued', () => {
		const ask: PendingAsk = {
			id: 'q1',
			ref: 'store/main',
			at: 1,
			kind: 'question',
			input: { questions: [{ question: 'Which table?', options: [] }] },
			questions: [
				{
					question: 'Which table?',
					options: [{ label: 'New' }, { label: 'Reuse' }],
					multiSelect: false,
				},
			],
		};
		const { state, effects } = run(
			[
				{ type: 'ask_opened', ask },
				{ type: 'send', ref: 'store/main', text: 'just discard it' },
			],
			idleSession(),
		);

		expect(effects[0]).toMatchObject({
			type: 'resolve_ask',
			ref: 'store/main',
			askId: 'q1',
			result: {
				behavior: 'allow',
				updatedInput: { answers: { 'Which table?': 'just discard it' } },
			},
		});
		expect(state.asks).toEqual([]);
		expect(state.sessions['store/main']?.queue).toEqual([]);
		expect(state.sessions['store/main']?.status).toBe('running');
	});

	it('words sent while a permission or a plan waits → "no", with the words as what to do instead', () => {
		const permission = run(
			[{ type: 'send', ref: 'store/main', text: 'push to a new branch instead' }],
			blocked().state,
		);
		expect(permission.effects[0]).toMatchObject({
			result: { behavior: 'deny', message: 'push to a new branch instead' },
		});
		expect(permission.state.sessions['store/main']?.queue).toEqual([]);

		const plan: PendingAsk = {
			id: 'p1',
			ref: 'store/main',
			at: 1,
			kind: 'plan',
			input: { plan: 'x' },
			plan: 'x',
		};
		const { effects } = run(
			[
				{ type: 'ask_opened', ask: plan },
				{ type: 'send', ref: 'store/main', text: 'skip step 3' },
			],
			idleSession(),
		);
		expect(effects[0]).toMatchObject({ result: { behavior: 'deny', message: 'skip step 3' } });
	});

	it('words for another session are not taken as the answer', () => {
		const { state, effects } = run(
			[{ type: 'send', ref: 'store/wrk1', text: 'run the tests' }],
			run(
				[
					{ type: 'activate', ref: 'store/wrk1' },
					{ type: 'session_started', ref: 'store/wrk1' },
				],
				blocked().state,
			).state,
		);
		expect(effects).toEqual([{ type: 'worker_send', ref: 'store/wrk1', text: 'run the tests' }]);
		expect(state.asks).toHaveLength(1);
	});

	it('worker exits while blocked → asks dropped, session stopped with its error', () => {
		const { state } = run(
			[{ type: 'worker_exited', ref: 'store/main', error: 'boom' }],
			blocked().state,
		);

		expect(state.asks).toEqual([]);
		expect(state.sessions['store/main']).toMatchObject({ status: 'stopped', error: 'boom' });
	});
});

describe('denials', () => {
	it('denied → recorded for the page', () => {
		const { state, effects } = run(
			[{ type: 'denied', ref: 'store/main', toolName: 'Bash', summary: 'run git push' }],
			idleSession(),
		);

		expect(state.denials).toHaveLength(1);
		expect(effects).toEqual([]);
	});

	it('allow it on an idle session → mode switched for one retry, retry sent', () => {
		const denied = run(
			[{ type: 'denied', ref: 'store/main', toolName: 'Bash', summary: 'run git push' }],
			idleSession(),
		).state;
		const denialId = denied.denials[0]?.id ?? '';
		const { state, effects } = run([{ type: 'allow_denied', denialId }], denied);

		expect(effects[0]).toEqual({ type: 'worker_set_mode', ref: 'store/main', mode: 'default' });
		expect(effects[1]).toMatchObject({ type: 'worker_send', ref: 'store/main' });
		expect(state.sessions['store/main']?.allowOnce).toEqual({
			toolName: 'Bash',
			summary: 'run git push',
			earlierAskIds: [],
		});
		// The retry is sent on the developer's behalf: it shows in the stream and clears needs_user.
		expect(state.sessions['store/main']?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: expect.stringContaining('run git push'),
		});
		expect(state.sessions['store/main']?.needsUser).toBeNull();

		const ended = run(
			[{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: 'pushed' }],
			state,
		);
		expect(ended.effects).toContainEqual({
			type: 'worker_set_mode',
			ref: 'store/main',
			mode: 'auto',
		});
		expect(ended.state.sessions['store/main']?.allowOnce).toBeNull();
	});

	const deny = (start: State, summary = 'run git push'): State =>
		run([{ type: 'denied', ref: 'store/main', toolName: 'Bash', summary }], start).state;
	const allow = (denied: State): ReducerResult =>
		run([{ type: 'allow_denied', denialId: denied.denials.at(-1)?.id ?? '' }], denied);
	const running = (): State =>
		run([{ type: 'send', ref: 'store/main', text: 'push it' }], idleSession()).state;
	const opened = (id: string, summary = 'run git push', ref = 'store/main'): Input => ({
		type: 'ask_opened',
		ask: { ...permissionAsk(id, ref), summary } as PendingAsk,
	});

	it('allow it on a running session → pushed into the turn now, not queued', () => {
		const { state, effects } = allow(deny(running()));

		expect(effects).toEqual([
			{ type: 'worker_set_mode', ref: 'store/main', mode: 'default' },
			{
				type: 'worker_send',
				ref: 'store/main',
				text: 'The user allows this once: retry "run git push" now.',
			},
		]);
		expect(state.sessions['store/main']?.queue).toEqual([]);
		expect(state.sessions['store/main']?.status).toBe('running');
	});

	it('allow it on a stopped session → queued for its start', () => {
		const stopped = run(
			[{ type: 'worker_exited', ref: 'store/main', error: null }],
			deny(idleSession()),
		).state;
		const { state } = allow(stopped);

		expect(state.sessions['store/main']?.queue.map((message) => message.text)).toEqual([
			'The user allows this once: retry "run git push" now.',
		]);
	});

	it('the retried call asks → allowed at once, auto mode back', () => {
		const allowed = allow(deny(running())).state;
		const { state, effects } = run([opened('p1')], allowed);

		expect(effects).toEqual([
			{
				type: 'resolve_ask',
				ref: 'store/main',
				askId: 'p1',
				result: { behavior: 'allow', updatedInput: { command: 'git push' } },
			},
			{ type: 'worker_set_mode', ref: 'store/main', mode: 'auto' },
		]);
		expect(state.asks).toEqual([]);
		expect(state.sessions['store/main']?.allowOnce).toBeNull();
	});

	it('another call asks first → asked as usual; once answered, auto mode is back', () => {
		const allowed = allow(deny(running())).state;
		const asked = run([opened('p2', 'run rm -rf dist')], allowed);

		expect(asked.state.asks.map((ask) => ask.id)).toEqual(['p2']);

		const answered = run(
			[{ type: 'answer_permission', askId: 'p2', decision: 'deny' }],
			asked.state,
		);

		expect(answered.effects).toContainEqual({
			type: 'worker_set_mode',
			ref: 'store/main',
			mode: 'auto',
		});
		expect(answered.state.sessions['store/main']?.allowOnce).toBeNull();
	});

	it('the same call from another session is still asked', () => {
		const withWrk1 = run(
			[
				{ type: 'activate', ref: 'store/wrk1' },
				{ type: 'session_started', ref: 'store/wrk1' },
			],
			allow(deny(running())).state,
		).state;
		const { state } = run([opened('p3', 'run git push', 'store/wrk1')], withWrk1);

		expect(state.asks.map((ask) => ask.id)).toEqual(['p3']);
		expect(state.sessions['store/main']?.allowOnce).not.toBeNull();
	});

	it('a second denial and allow while one waits → the newer call is the one allowed', () => {
		const first = allow(deny(running())).state;
		const second = allow(deny(first, 'run npm publish')).state;

		expect(second.sessions['store/main']?.allowOnce).toEqual({
			toolName: 'Bash',
			summary: 'run npm publish',
			earlierAskIds: [],
		});
		expect(run([opened('p4')], second).state.asks.map((ask) => ask.id)).toEqual(['p4']);
	});

	it('allow it on a blocked session → pushed now; on a starting one → queued', () => {
		const blocked = run([opened('p5', 'run ls')], running()).state;
		const pushed = allow(deny(blocked));
		const startingState = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'activate', ref: 'store/main' },
		]).state;
		const starting = allow(deny(startingState));

		expect(pushed.effects.map((effect) => effect.type)).toEqual(['worker_set_mode', 'worker_send']);
		expect(pushed.state.sessions['store/main']?.queue).toEqual([]);
		expect(starting.state.sessions['store/main']?.queue).toHaveLength(1);
		expect(starting.effects.map((effect) => effect.type)).toEqual(['worker_set_mode']);
	});

	const RETRY = 'The user allows this once: retry "run git push" now.';
	const retrySends = (effects: Effect[]): Effect[] =>
		effects.filter((effect) => effect.type === 'worker_send');

	it('allow it on an idle session → the stream shows an approval; the worker gets the retry as before', () => {
		const { state, effects } = allow(deny(idleSession()));

		expect(state.sessions['store/main']?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: RETRY,
			isApproval: true,
		});
		expect(retrySends(effects)).toEqual([{ type: 'worker_send', ref: 'store/main', text: RETRY }]);
	});

	it("allow it on a running session → an approval in the turn; the running request is still the developer's", () => {
		const { state, effects } = allow(deny(running()));
		const session = state.sessions['store/main'];

		expect(session?.stream.at(-1)).toMatchObject({ kind: 'user', text: RETRY, isApproval: true });
		expect(session?.requests.at(-1)?.text).toBe('push it');
		expect(retrySends(effects)).toEqual([{ type: 'worker_send', ref: 'store/main', text: RETRY }]);
	});

	it('allow it on a starting session → queued; once drained it shows as the approval', () => {
		const startingState = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'activate', ref: 'store/main' },
		]).state;
		const queued = allow(deny(startingState)).state;
		const { state, effects } = run([{ type: 'session_started', ref: 'store/main' }], queued);

		expect(state.sessions['store/main']?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: RETRY,
			isApproval: true,
		});
		expect(retrySends(effects)).toEqual([{ type: 'worker_send', ref: 'store/main', text: RETRY }]);
	});

	it("the developer's own words → no approval flag", () => {
		expect(running().sessions['store/main']?.stream.at(-1)).toEqual(
			expect.not.objectContaining({ isApproval: true }),
		);
	});

	it('blocked on another call when allowed → answering that one keeps the allowance for the retry', () => {
		const blocked = run([opened('p7', 'run ls')], running()).state;
		const allowed = allow(deny(blocked)).state;
		const answered = run([{ type: 'answer_permission', askId: 'p7', decision: 'allow' }], allowed);
		const retried = run([opened('p8')], answered.state);

		expect(answered.effects.some((effect) => effect.type === 'worker_set_mode')).toBe(false);
		expect(answered.state.sessions['store/main']?.allowOnce).not.toBeNull();
		expect(retried.effects.map((effect) => effect.type)).toEqual([
			'resolve_ask',
			'worker_set_mode',
		]);
	});

	it('the retried call asks while a /clear is held → allowed, and the /clear stays held', () => {
		const held = run(
			[{ type: 'send', ref: 'store/main', text: '/clear' }],
			allow(deny(running())).state,
		).state;
		const heldIds = held.asks.map((ask) => ask.id);
		const { state, effects } = run([opened('p6')], held);

		expect(heldIds).toHaveLength(1);
		expect(state.asks.map((ask) => ask.id)).toEqual(heldIds);
		expect(effects.map((effect) => effect.type)).toEqual(['resolve_ask', 'worker_set_mode']);
	});

	it('an interrupt, a stop or the worker exiting ends the allowance', () => {
		const allowed = allow(deny(running())).state;
		const interrupted = run([{ type: 'interrupt', ref: 'store/main' }], allowed);
		const exited = run([{ type: 'worker_exited', ref: 'store/main', error: null }], allowed);
		const stopped = run([{ type: 'deactivate', ref: 'store/main' }], allowed);

		expect(interrupted.effects).toContainEqual({
			type: 'worker_set_mode',
			ref: 'store/main',
			mode: 'auto',
		});
		expect(interrupted.state.sessions['store/main']?.allowOnce).toBeNull();
		expect(exited.state.sessions['store/main']?.allowOnce).toBeNull();
		expect(stopped.state.sessions['store/main']?.allowOnce).toBeNull();
	});
});

describe('a turn the session starts by itself (a background agent reported back)', () => {
	const activity: Input[] = [
		{ type: 'text_delta', ref: 'store/main', text: 'The research is back.' },
		{ type: 'assistant_text', ref: 'store/main', text: 'The research is back.' },
		{ type: 'tool', ref: 'store/main', name: 'Read', summary: 'read notes.md' },
	];

	it('idle + text or a tool → running', () => {
		for (const input of activity) {
			expect(run([input], idleSession()).state.sessions['store/main']?.status).toBe('running');
		}
	});

	it('words typed meanwhile queue behind it; they never cut into it', () => {
		const working = run([activity[2] as Input], idleSession()).state;
		const { state, effects } = run([{ type: 'send', ref: 'store/main', text: 'Valid.' }], working);

		expect(state.sessions['store/main']?.queue.map((message) => message.text)).toEqual(['Valid.']);
		expect(effects.some((effect) => effect.type === 'worker_interrupt')).toBe(false);
	});

	it('blocked, starting or stopped stay as they are', () => {
		const stopped = createInitialState();
		const withSession = run(
			[{ type: 'worktrees', worktrees: [worktree('store/main')] }],
			stopped,
		).state;
		const blocked = run([{ type: 'ask_opened', ask: permissionAsk('b1') }], idleSession()).state;
		const starting = run([{ type: 'activate', ref: 'store/main' }], withSession).state;

		expect(run([activity[2] as Input], withSession).state.sessions['store/main']?.status).toBe(
			'stopped',
		);
		expect(run([activity[2] as Input], blocked).state.sessions['store/main']?.status).toBe(
			'blocked',
		);
		expect(run([activity[2] as Input], starting).state.sessions['store/main']?.status).toBe(
			'starting',
		);
	});
});

describe('turn_ended', () => {
	const ended = (text: string): State =>
		run(
			[
				{ type: 'send', ref: 'store/main', text: 'run the tests' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0.2, text },
			],
			idleSession(),
		).state;

	it('turn with text → idle, nothing more to do', () => {
		const { state, effects } = run(
			[
				{ type: 'send', ref: 'store/main', text: 'run the tests' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0.2, text: 'All 40 pass.' },
			],
			idleSession(),
		);

		expect(state.sessions['store/main']?.status).toBe('idle');
		expect(effects).toEqual([]);
	});

	it('the final message opens with <spoken asks> → the session needs the developer, in those words', () => {
		const session = ended('<spoken asks>Ship it?</spoken>\n\nThe build is green.').sessions[
			'store/main'
		];

		expect(session?.needsUser).toEqual({ text: 'Ship it?', at: 1001 });
	});

	it('a plain <spoken> line, or no tag → nothing waits on the developer', () => {
		expect(
			ended('<spoken>Tests pass.</spoken> All 40.').sessions['store/main']?.needsUser,
		).toBeNull();
		expect(ended('All 40 pass.').sessions['store/main']?.needsUser).toBeNull();
	});

	it('no tag, a reply to a send that closes on a question → it waits on the developer for that question', () => {
		expect(
			ended('All 40 pass.\n\nThe branch is ready. Should I push it?').sessions['store/main']
				?.needsUser,
		).toEqual({ text: 'Should I push it?', at: 1001 });
		expect(
			ended('<spoken>Tests pass.</spoken> Should I push it?').sessions['store/main']?.needsUser,
		).toBeNull();
	});

	it('no tag, a turn the session started itself that closes on a question → nothing new waits', () => {
		const selfStarted = run(
			[
				{ type: 'turn_started', ref: 'store/main' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: 'Build done. Deploy it?' },
			],
			idleSession(),
		).state;

		expect(selfStarted.sessions['store/main']?.needsUser).toBeNull();
	});

	it('needs the developer, then words sent to it → the flag clears', () => {
		const waiting = ended('<spoken asks>Ship it?</spoken>');
		const sent = run([{ type: 'send', ref: 'store/main', text: 'yes' }], waiting).state;

		expect(sent.sessions['store/main']?.needsUser).toBeNull();
	});

	it('needs the developer, then a turn it started itself ends with no tag → it still waits on them', () => {
		const waiting = ended('<spoken asks>Ship it?</spoken>');
		const selfStarted = run(
			[
				{ type: 'turn_started', ref: 'store/main' },
				{
					type: 'turn_ended',
					ref: 'store/main',
					costUsd: 0,
					text: 'The background build finished.',
				},
			],
			waiting,
		).state;

		expect(selfStarted.sessions['store/main']?.needsUser).toEqual({ text: 'Ship it?', at: 1001 });
	});

	it('needs the developer, then a newer <spoken asks> → the newer one replaces it', () => {
		const waiting = ended('<spoken asks>Ship it?</spoken>');
		const replaced = run(
			[
				{ type: 'turn_started', ref: 'store/main' },
				{
					type: 'turn_ended',
					ref: 'store/main',
					costUsd: 0,
					text: '<spoken asks>Tag it too?</spoken>',
				},
			],
			waiting,
		).state;

		expect(replaced.sessions['store/main']?.needsUser?.text).toBe('Tag it too?');
	});

	it("cost is the SDK's latest running total, never a sum; a zeroed result keeps it", () => {
		const { state } = run(
			[
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0.1, text: '' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0.25, text: '' },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: '' },
			],
			idleSession(),
		);

		expect(state.sessions['store/main']?.costUsd).toBeCloseTo(0.25);
	});
});

describe('stream', () => {
	it('deltas build a draft; the complete block replaces it', () => {
		const { state } = run(
			[
				{ type: 'text_delta', ref: 'store/main', text: 'Hel' },
				{ type: 'text_delta', ref: 'store/main', text: 'lo' },
			],
			idleSession(),
		);
		expect(state.sessions['store/main']?.draft).toBe('Hello');

		const done = run([{ type: 'assistant_text', ref: 'store/main', text: 'Hello' }], state).state;
		expect(done.sessions['store/main']?.draft).toBe('');
		expect(done.sessions['store/main']?.stream.at(-1)).toMatchObject({
			kind: 'text',
			text: 'Hello',
		});
	});

	it('stream is capped', () => {
		const inputs: Input[] = Array.from({ length: 450 }, (_, i) => ({
			type: 'tool',
			ref: 'store/main',
			name: 'Read',
			summary: `read ${i}`,
		}));
		const { state } = run(inputs, idleSession());

		expect(state.sessions['store/main']?.stream).toHaveLength(400);
		expect(state.sessions['store/main']?.stream.at(-1)).toMatchObject({ summary: 'read 449' });
	});
});

describe('worktrees', () => {
	it('the setup session sorts first, then by ref', () => {
		const { state } = run([
			{
				type: 'worktrees',
				worktrees: [
					worktree('store/wrk1'),
					worktree('setup', { isPinned: true }),
					worktree('checkout/main'),
				],
			},
		]);

		expect(state.order).toEqual(['setup', 'checkout/main', 'store/wrk1']);
	});

	it('a removed worktree with a live worker is kept until it exits', () => {
		const { state } = run(
			[{ type: 'worktrees', worktrees: [worktree('store/wrk1')] }],
			idleSession(),
		);

		expect(state.sessions['store/main']?.status).toBe('idle');
		expect(state.order).toContain('store/main');
	});

	it('viewing a worktree that disappears → back to Active', () => {
		const viewing = run(
			[{ type: 'switch_view', view: { kind: 'session', ref: 'store/wrk1' } }],
			idleSession(),
		).state;
		const { state } = run([{ type: 'worktrees', worktrees: [worktree('store/main')] }], viewing);

		expect(state.view).toEqual({ kind: 'active' });
	});

	it('restore_view of a known session → shown and focused, no effect', () => {
		const { state, effects } = run(
			[{ type: 'restore_view', view: { kind: 'session', ref: 'store/main' } }],
			idleSession(),
		);

		expect(state.view).toEqual({ kind: 'session', ref: 'store/main', from: 'active' });
		expect(state.focus).toBe('store/main');
		expect(effects).toEqual([]);
	});

	it('restore_view of a session that is gone → the view stays', () => {
		const start = idleSession();
		const { state } = run(
			[{ type: 'restore_view', view: { kind: 'session', ref: 'store/wrk9' } }],
			start,
		);

		expect(state.view).toEqual(start.view);
	});
});

describe('determinism', () => {
	it('same stamped inputs → same state (what browsers rely on)', () => {
		const inputs: Input[] = [
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'send', ref: 'store/main', text: 'hi' },
			{ type: 'session_started', ref: 'store/main' },
			{ type: 'assistant_text', ref: 'store/main', text: 'hello' },
		];

		expect(run(inputs).state).toEqual(run(inputs).state);
	});
});

describe('compaction', () => {
	const since = (state: State) => state.sessions['store/main']?.compactingSince;
	const compacting = (isCompacting: boolean): Input => ({
		type: 'compacting',
		ref: 'store/main',
		isCompacting,
	});

	it('starts at its first "compacting", keeps that time, ends on false', () => {
		const started = run([compacting(true)], idleSession()).state;
		const again = run([compacting(true)], started).state;

		expect(since(started)).toBe(1000);
		expect(since(again)).toBe(1000);
		expect(since(run([compacting(false)], again).state)).toBeNull();
	});

	it('no effect: the page shows it', () => {
		const started = run([compacting(true)], idleSession());

		expect(started.effects).toEqual([]);
		expect(since(started.state)).toBe(1000);
	});

	it('the turn ending, an interrupt, a stop, the worker exiting, a new process or a /clear clear it', () => {
		const running = run(
			[{ type: 'send', ref: 'store/main', text: 'compact' }, compacting(true)],
			idleSession(),
		).state;

		for (const input of [
			{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: '' },
			{ type: 'interrupt', ref: 'store/main' },
			{ type: 'deactivate', ref: 'store/main' },
			{ type: 'worker_exited', ref: 'store/main', error: null },
			{ type: 'session_started', ref: 'store/main' },
			{ type: 'conversation_reset', ref: 'store/main' },
		] as Input[]) {
			expect(since(run([input], running).state)).toBeNull();
		}
	});
});

describe('history_restored', () => {
	const restored = [
		{ id: 'h:u1', at: 1, kind: 'user' as const, text: 'run the tests' },
		{ id: 'h:a1:0', at: 2, kind: 'text' as const, text: 'All pass.' },
	];

	it('empty stream → filled with the restored items', () => {
		const { state } = run(
			[{ type: 'history_restored', ref: 'store/main', items: restored }],
			idleSession(),
		);
		expect(state.sessions['store/main']?.stream).toEqual(restored);
	});

	it('stream already has live lines → the older history goes before them, the live lines stay', () => {
		const live = run([{ type: 'send', ref: 'store/main', text: 'hello' }], idleSession()).state;
		const { state } = run([{ type: 'history_restored', ref: 'store/main', items: restored }], live);
		expect(state.sessions['store/main']?.stream).toEqual([
			...restored,
			expect.objectContaining({ kind: 'user', text: 'hello' }),
		]);
	});

	it('history no older than what shows → nothing added', () => {
		const live = run([{ type: 'send', ref: 'store/main', text: 'hello' }], idleSession()).state;
		const { state } = run(
			[
				{
					type: 'history_restored',
					ref: 'store/main',
					items: [{ id: 'late', at: 99_999, kind: 'text', text: 'later' }],
				},
			],
			live,
		);
		expect(state.sessions['store/main']?.stream.map((item) => item.kind)).toEqual(['user']);
	});

	it('second restore → ignored', () => {
		const { state } = run(
			[
				{ type: 'history_restored', ref: 'store/main', items: restored },
				{
					type: 'history_restored',
					ref: 'store/main',
					items: [{ id: 'x', at: 3, kind: 'text', text: 'other' }],
				},
			],
			idleSession(),
		);
		expect(state.sessions['store/main']?.stream).toEqual(restored);
	});

	it('other sessions untouched', () => {
		const { state } = run(
			[{ type: 'history_restored', ref: 'store/main', items: restored }],
			idleSession(),
		);
		expect(state.sessions['store/wrk1']?.stream).toEqual([]);
	});

	it('live output after a restore → appended after the restored lines', () => {
		const { state } = run(
			[
				{ type: 'history_restored', ref: 'store/main', items: restored },
				{ type: 'assistant_text', ref: 'store/main', text: 'Back again.' },
			],
			idleSession(),
		);
		expect(
			state.sessions['store/main']?.stream.map((item) =>
				item.kind === 'text' || item.kind === 'user' ? item.text : item.kind,
			),
		).toEqual(['run the tests', 'All pass.', 'Back again.']);
	});
});

describe('dev servers', () => {
	const web = (state: 'running' | 'died') => ({
		name: 'web',
		port: 3000,
		url: null,
		state,
		detail: null,
	});

	it('start → marked starting, one dev effect; the verdict clears starting', () => {
		const started = run([{ type: 'dev_start', ref: 'store/main' }], idleSession());
		expect(started.effects).toEqual([{ type: 'dev', ref: 'store/main', action: 'start' }]);
		expect(started.state.devStarting).toEqual(['store/main']);

		const settled = run(
			[{ type: 'dev_servers', ref: 'store/main', servers: [web('running')], isSettled: true }],
			started.state,
		);
		expect(settled.state.devStarting).toEqual([]);
		expect(settled.state.devServers['store/main']).toEqual([web('running')]);
	});

	it('a routine look does not end a start that is still being watched', () => {
		const started = run([{ type: 'dev_start', ref: 'store/main' }], idleSession()).state;
		const looked = run(
			[{ type: 'dev_servers', ref: 'store/main', servers: [web('running')], isSettled: false }],
			started,
		).state;
		expect(looked.devStarting).toEqual(['store/main']);
	});

	it('no servers any more → the worktree leaves the map', () => {
		const withServers = run(
			[{ type: 'dev_servers', ref: 'store/main', servers: [web('running')], isSettled: false }],
			idleSession(),
		).state;
		expect(
			run([{ type: 'dev_servers', ref: 'store/main', servers: [], isSettled: true }], withServers)
				.state.devServers,
		).toEqual({});
	});

	it('stop → servers and its offer forgotten, one dev effect', () => {
		const withOffer = run(
			[
				{ type: 'dev_servers', ref: 'store/main', servers: [web('died')], isSettled: false },
				{ type: 'dev_offer', offer: { ref: 'store/main', servers: ['web'], at: 1 } },
			],
			idleSession(),
		).state;
		const stopped = run([{ type: 'dev_stop', ref: 'store/main' }], withOffer);
		expect(stopped.effects).toEqual([{ type: 'dev', ref: 'store/main', action: 'stop' }]);
		expect(stopped.state.devServers).toEqual({});
		expect(stopped.state.devOffer).toBeNull();
	});

	it('fix → consumed once: the second has nothing to fix', () => {
		const withOffer = run(
			[{ type: 'dev_offer', offer: { ref: 'store/main', servers: ['web'], at: 1 } }],
			idleSession(),
		).state;
		const first = run([{ type: 'fix_dev', ref: 'store/main' }], withOffer);
		expect(first.effects).toEqual([{ type: 'fix_dev', ref: 'store/main', servers: ['web'] }]);
		expect(run([{ type: 'fix_dev', ref: 'store/main' }], first.state).effects).toEqual([]);
	});

	it('fix after the offer went stale → nothing: a late yes fixes nothing', () => {
		const withOffer = run(
			[
				{
					type: 'dev_offer',
					offer: { ref: 'store/main', servers: ['web'], at: 1000 - 3 * 60_000 },
				},
			],
			idleSession(),
		).state;
		expect(run([{ type: 'fix_dev', ref: 'store/main' }], withOffer).effects).toEqual([]);
	});

	it('fix for a worktree the offer is not about → nothing', () => {
		const withOffer = run(
			[{ type: 'dev_offer', offer: { ref: 'store/main', servers: ['web'], at: 1 } }],
			idleSession(),
		).state;
		expect(run([{ type: 'fix_dev', ref: 'store/wrk1' }], withOffer).effects).toEqual([]);
	});

	it("fix named servers → only the failed ones; another ref's offer kept, its own spent", () => {
		const servers = [web('died'), { ...web('running'), name: 'api' }];
		const listed = run(
			[{ type: 'dev_servers', ref: 'store/main', servers, isSettled: true }],
			idleSession(),
		).state;
		const other = { ref: 'store/wrk1', servers: ['web'], at: 1 };
		const own = { ref: 'store/main', servers: ['web'], at: 1 };
		const fix: Input = { type: 'fix_dev_servers', ref: 'store/main', servers: ['web', 'api'] };
		const withOther = run([fix], run([{ type: 'dev_offer', offer: other }], listed).state);
		const withOwn = run([fix], run([{ type: 'dev_offer', offer: own }], listed).state);

		expect(withOther.effects).toEqual([{ type: 'fix_dev', ref: 'store/main', servers: ['web'] }]);
		expect(withOther.state.devOffer).toEqual(other);
		expect(withOwn.state.devOffer).toBeNull();
		expect(
			run([{ type: 'fix_dev_servers', ref: 'store/main', servers: ['api'] }], listed).effects,
		).toEqual([]);
		expect(
			run([{ type: 'fix_dev_servers', ref: 'nope/main', servers: ['web'] }], listed).effects,
		).toEqual([]);
	});

	it('unknown worktree → start and stop ignored', () => {
		expect(run([{ type: 'dev_start', ref: 'nope/main' }], idleSession()).effects).toEqual([]);
		expect(run([{ type: 'dev_stop', ref: 'nope/main' }], idleSession()).effects).toEqual([]);
	});
});

describe('questions with several parts', () => {
	interface QuestionSpec {
		question: string;
		options: string[];
	}

	const question = (questions: QuestionSpec[]): PendingAsk => ({
		id: 'q1',
		ref: 'store/main',
		at: 1,
		kind: 'question',
		input: {},
		questions: questions.map((spec) => ({
			question: spec.question,
			multiSelect: false,
			options: spec.options.map((label) => ({ label })),
		})),
	});

	it('several questions answered one at a time → stored, then sent together', () => {
		const ask = question([
			{ question: 'Which table?', options: ['A', 'B'] },
			{ question: 'Which index?', options: ['C'] },
		]);
		const opened = run([{ type: 'ask_opened', ask }], idleSession()).state;
		const first = run([{ type: 'send', ref: 'store/main', text: 'the first one' }], opened);

		expect(first.effects).toEqual([]);
		expect(first.state.asks[0]).toMatchObject({ answers: { 'Which table?': 'the first one' } });

		const second = run(
			[
				{
					type: 'answer_question',
					askId: ask.id,
					answers: { 'Which index?': 'C' },
				},
			],
			first.state,
		);

		expect(second.state.asks).toHaveLength(0);
		expect(second.effects).toContainEqual({
			type: 'resolve_ask',
			ref: 'store/main',
			askId: ask.id,
			result: {
				behavior: 'allow',
				updatedInput: { answers: { 'Which table?': 'the first one', 'Which index?': 'C' } },
			},
		});
	});

	it('three questions → each answer stored, resolved with all', () => {
		const ask = question([
			{ question: 'Which table?', options: ['A'] },
			{ question: 'Which index?', options: ['B'] },
			{ question: 'What name?', options: [] },
		]);
		const opened = run([{ type: 'ask_opened', ask }], idleSession()).state;
		const said = (answers: Record<string, string>, state: typeof opened) =>
			run([{ type: 'answer_question', askId: ask.id, answers }], state);
		const one = said({ 'Which table?': 'A' }, opened);
		const two = said({ 'Which index?': 'B' }, one.state);
		const three = said({ 'What name?': 'orders_idx' }, two.state);

		expect(one.effects).toEqual([]);
		expect(two.effects).toEqual([]);
		expect(three.state.asks).toHaveLength(0);
		expect(three.effects).toContainEqual(
			expect.objectContaining({
				type: 'resolve_ask',
				ref: 'store/main',
				result: {
					behavior: 'allow',
					updatedInput: {
						answers: { 'Which table?': 'A', 'Which index?': 'B', 'What name?': 'orders_idx' },
					},
				},
			}),
		);
	});

	it('words for a question prompt with no questions → it resolves with no answers', () => {
		const opened = run([{ type: 'ask_opened', ask: question([]) }], idleSession()).state;

		expect(
			run([{ type: 'send', ref: 'store/main', text: 'go ahead' }], opened).effects,
		).toContainEqual({
			type: 'resolve_ask',
			ref: 'store/main',
			askId: 'q1',
			result: { behavior: 'allow', updatedInput: { answers: {} } },
		});
	});

	it('an answer for an ask that is gone → nothing happens', () => {
		const state = idleSession();

		expect(run([{ type: 'answer_question', askId: 'nope', answers: { x: 'y' } }], state)).toEqual({
			state: expect.anything(),
			effects: [],
		});
	});

	it('a click on the page → stored quietly; an answer to a question it lacks → ignored', () => {
		const ask = question([
			{ question: 'Which table?', options: ['A'] },
			{ question: 'Which index?', options: ['B'] },
		]);
		const opened = run([{ type: 'ask_opened', ask }], idleSession()).state;
		const clicked = run(
			[
				{
					type: 'answer_question',
					askId: ask.id,
					answers: { 'Which table?': 'A', 'Which view?': 'X' },
				},
			],
			opened,
		);

		expect(clicked.effects).toEqual([]);
		expect(clicked.state.asks[0]).toMatchObject({ answers: { 'Which table?': 'A' } });
		expect(clicked.state.asks[0]).not.toMatchObject({ answers: { 'Which view?': 'X' } });
	});
});

describe("a session's first message since it started", () => {
	it('start marks it fresh; the first message sent clears that', () => {
		const started = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'activate', ref: 'store/main' },
			{ type: 'session_started', ref: 'store/main' },
		]).state;
		expect(started.sessions['store/main']?.isFresh).toBe(true);
		expect(
			run([{ type: 'send', ref: 'store/main', text: 'hi' }], started).state.sessions['store/main']
				?.isFresh,
		).toBe(false);
	});

	it('a message queued while starting clears it when it goes out', () => {
		const queued = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'activate', ref: 'store/main' },
			{ type: 'send', ref: 'store/main', text: 'hi' },
		]).state;
		expect(queued.sessions['store/main']?.isFresh).toBe(true);
		expect(
			run([{ type: 'session_started', ref: 'store/main' }], queued).state.sessions['store/main']
				?.isFresh,
		).toBe(false);
	});
});

describe('requests: what a session was last asked', () => {
	it('each message sent is recorded with its time, the last three kept', () => {
		const { state } = run(
			['one', 'two', 'three', 'four'].flatMap((text): Input[] => [
				{ type: 'send', ref: 'store/main', text },
				{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: 'ok' },
			]),
			idleSession(),
		);
		expect(state.sessions['store/main']?.requests.map((request) => request.text)).toEqual([
			'two',
			'three',
			'four',
		]);
	});

	it('queued behind a running turn → recorded only once it goes out', () => {
		const { state } = run(
			[
				{ type: 'send', ref: 'store/main', text: 'first' },
				{ type: 'send', ref: 'store/main', text: 'later' },
			],
			idleSession(),
		);
		expect(state.sessions['store/main']?.requests.map((request) => request.text)).toEqual([
			'first',
		]);
	});
});

describe('an input this reducer does not know', () => {
	it('throws: a client on older code must reload, never keep a state that drifts from the server', () =>
		expect(() =>
			reduce(createInitialState(), {
				seq: 1,
				at: 0,
				id: 'i1',
				input: { type: 'added_later' } as unknown as Input,
			}),
		).toThrow('unknown input: added_later'));
});

describe('what a session shows', () => {
	it('an image and a doc become lines; the same doc or picture again stays one line', () => {
		const { state } = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'image', ref: 'store/main', name: 'a.png', alt: 'login' },
			{ type: 'doc', ref: 'store/main', url: 'https://claude.ai/artifact/a1', title: 'Retry plan' },
			{ type: 'doc', ref: 'store/main', url: 'https://claude.ai/artifact/a1', title: 'Retry plan' },
			{ type: 'image', ref: 'store/main', name: 'a.png', alt: 'login' },
			{ type: 'image', ref: 'store/main', name: 'b.png', alt: '' },
		]);

		expect(
			state.sessions['store/main']?.stream.map((item) =>
				item.kind === 'image' ? item.name : item.kind === 'doc' ? item.url : item.kind,
			),
		).toEqual(['a.png', 'https://claude.ai/artifact/a1', 'b.png']);
	});
});

describe('what a session shows: the same picture in a later turn', () => {
	it('shows again — the developer asked for it again', () => {
		const { state } = run([
			{ type: 'worktrees', worktrees: [worktree('store/main')] },
			{ type: 'session_started', ref: 'store/main' },
			{ type: 'image', ref: 'store/main', name: 'a.png', alt: '' },
			{ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: '' },
			{ type: 'send', ref: 'store/main', text: 'show me the page again' },
			{ type: 'image', ref: 'store/main', name: 'a.png', alt: '' },
		]);

		expect(
			state.sessions['store/main']?.stream.filter((item) => item.kind === 'image'),
		).toHaveLength(2);
	});
});

describe('a crash with words waiting', () => {
	const REF_A = 'store-front/main';
	const sent = (): State =>
		reduce(
			reduce(createInitialState(), {
				seq: 1,
				at: 0,
				id: 'i1',
				input: {
					type: 'worktrees',
					worktrees: [
						{ ref: REF_A, label: REF_A, branch: 'main', cwd: '/w', dirs: [], isPinned: false },
					],
				},
			}).state,
			{
				seq: 2,
				at: 1,
				id: 'i2',
				input: { type: 'send', ref: REF_A, text: 'list the workspaces' },
			},
		).state;

	it('the session could not start → the words kept, its error on the page, nothing else', () => {
		const crashed = reduce(sent(), {
			seq: 3,
			at: 2,
			id: 'i3',
			input: { type: 'worker_exited', ref: REF_A, error: 'Claude Code native binary not found' },
		});

		expect(crashed.effects).toEqual([]);
		expect(crashed.state.sessions[REF_A]?.error).toBe('Claude Code native binary not found');
		expect(crashed.state.sessions[REF_A]?.queue).toHaveLength(1);
	});

	it('a clean exit with words waiting → the words go with it', () =>
		expect(
			reduce(sent(), {
				seq: 3,
				at: 2,
				id: 'i3',
				input: { type: 'worker_exited', ref: REF_A, error: null },
			}).effects,
		).toEqual([]));
});

describe('session_model', () => {
	it('records the model on the session; the same one again → nothing changes', () => {
		const started = run([
			{ type: 'worktrees', worktrees: [worktree('store-front/main')] },
			{ type: 'session_model', ref: 'store-front/main', model: 'claude-opus-5-5[1m]' },
		]);
		expect(started.state.sessions['store-front/main']?.model).toBe('claude-opus-5-5[1m]');

		const again = run(
			[{ type: 'session_model', ref: 'store-front/main', model: 'claude-opus-5-5[1m]' }],
			started.state,
		);
		expect(again.effects).toEqual([]);
		expect(again.state.sessions['store-front/main']?.model).toBe('claude-opus-5-5[1m]');
	});
});

describe('set_onboarded', () => {
	it('sets the flag; the same value again → still set, no effects', () => {
		const set = run([{ type: 'set_onboarded', onboarded: true }]);
		expect(set.state.onboarded).toBe(true);
		expect(set.effects).toEqual([]);

		const again = run([{ type: 'set_onboarded', onboarded: true }], set.state);
		expect(again.state.onboarded).toBe(true);
		expect(again.effects).toEqual([]);
	});
});

describe('save_debug_note', () => {
	it("the page's note → one save_debug_note effect with its words; state untouched", () => {
		const start = idleSession();
		const { state, effects } = run([{ type: 'save_debug_note', text: 'it asked twice' }], start);

		expect(effects).toEqual([{ type: 'save_debug_note', text: 'it asked twice' }]);
		expect(state.sessions).toEqual(start.sessions);
	});
});
