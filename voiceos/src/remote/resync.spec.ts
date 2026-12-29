import { describe, expect, it } from 'bun:test';
import type { Input, PendingAsk, State } from '../shared/protocol.js';
import { run, worktree } from '../../test/support/reduce.js';
import type { Snapshot } from './protocol.js';
import { planResync } from './resync.js';

const VM1 = { id: 'vm1', host: 'vm1', name: 'Build box' };
const REMOTE = 'vm1:store/main';

const mainWith = (inputs: Input[] = []): State =>
	run([
		{ type: 'machines', machines: [VM1] },
		{ type: 'worktrees', worktrees: [worktree(REMOTE)] },
		{ type: 'machine_resynced', id: 'vm1', inputs: [] },
		...inputs,
	]).state;

const snapshot = (patch: Partial<Snapshot> = {}): Snapshot => ({
	worktrees: [worktree('store/main')],
	sessions: [],
	asks: [],
	asides: [],
	...patch,
});

const plan = (ask: PendingAsk): PendingAsk => ask;

describe('planResync', () => {
	it('a fresh main, the remote working → started and running, nothing told', () => {
		const { inputs, finished } = planResync(
			mainWith(),
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'running', lastTurn: null }] }),
		);

		expect(inputs).toEqual([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'turn_started', ref: REMOTE },
		]);
		expect(finished).toEqual([]);
	});

	it("a fresh main → the session's / commands come back with it", () => {
		const REVIEW = { name: 'review', description: 'Review a change', argumentHint: '<pr>' };
		const { inputs } = planResync(
			mainWith(),
			'vm1',
			snapshot({
				sessions: [{ ref: 'store/main', status: 'idle', lastTurn: null, commands: [REVIEW] }],
			}),
		);

		expect(inputs).toEqual([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'commands_listed', ref: REMOTE, commands: [REVIEW] },
		]);
	});

	it("a fresh main → the session's context reading comes back with it", () => {
		const context = { used: 41_600, max: 200_000, compactAt: 167_000 };
		const { inputs } = planResync(
			mainWith(),
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'idle', lastTurn: null, context }] }),
		);

		expect(inputs).toEqual([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'context_usage', ref: REMOTE, ...context },
		]);
	});

	it("a fresh main → the session's model comes back with it", () => {
		const { inputs } = planResync(
			mainWith(),
			'vm1',
			snapshot({
				sessions: [
					{ ref: 'store/main', status: 'idle', lastTurn: null, model: 'claude-haiku-5-5' },
				],
			}),
		);

		expect(inputs).toEqual([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'session_model', ref: REMOTE, model: 'claude-haiku-5-5' },
		]);
	});

	it("a fresh main → the session's models come back with it", () => {
		const models = [{ id: 'opus', resolved: 'claude-opus-5-5', name: 'Opus 5.5', description: '' }];
		const { inputs } = planResync(
			mainWith(),
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'idle', lastTurn: null, models }] }),
		);

		expect(inputs).toEqual([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'models_listed', ref: REMOTE, models },
		]);
	});

	it('a fresh main, an old turn there → no news: not reported', () => {
		const { inputs } = planResync(
			mainWith(),
			'vm1',
			snapshot({
				sessions: [
					{
						ref: 'store/main',
						status: 'idle',
						lastTurn: { id: 't9', text: 'old', costUsd: 1, head: null },
					},
				],
			}),
		);

		expect(inputs).toEqual([{ type: 'session_started', ref: REMOTE }]);
	});

	it('the turn the main waited on ended out of reach → reported, with its commit', () => {
		const waiting = mainWith([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'send', ref: REMOTE, text: 'refactor it' },
		]);
		const { inputs, finished } = planResync(
			waiting,
			'vm1',
			snapshot({
				sessions: [
					{
						ref: 'store/main',
						status: 'idle',
						lastTurn: { id: 't1', text: 'Done.', costUsd: 0.3, head: null },
					},
				],
			}),
		);

		expect(inputs).toEqual([
			{ type: 'turn_ended', ref: REMOTE, costUsd: 0.3, text: 'Done.', turnId: 't1' },
		]);
		expect(finished).toEqual([REMOTE]);
	});

	it('a turn already reported → not again', () => {
		const known = mainWith([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'turn_ended', ref: REMOTE, costUsd: 0, text: 'Done.', turnId: 't1' },
		]);
		const { inputs } = planResync(
			known,
			'vm1',
			snapshot({
				sessions: [
					{
						ref: 'store/main',
						status: 'idle',
						lastTurn: { id: 't1', text: 'Done.', costUsd: 0, head: null },
					},
				],
			}),
		);

		expect(inputs).toEqual([]);
	});

	it('still working there → a notice that the gap is not shown', () => {
		const working = mainWith([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'send', ref: REMOTE, text: 'go' },
		]);
		const { inputs } = planResync(
			working,
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'running', lastTurn: null }] }),
		);

		expect(inputs).toEqual([expect.objectContaining({ type: 'session_notice', ref: REMOTE })]);
	});

	it('running here, gone there (its server restarted) → exited, words kept', () => {
		const working = mainWith([{ type: 'session_started', ref: REMOTE }]);
		const { inputs } = planResync(working, 'vm1', snapshot());

		expect(inputs).toEqual([expect.objectContaining({ type: 'worker_exited', ref: REMOTE })]);
		expect((inputs[0] as { error: string | null }).error).not.toBeNull();
	});

	it('asks → opened when only there, closed when only here', () => {
		const onlyHere = plan({
			id: 'vm1:ask-a',
			ref: REMOTE,
			at: 1,
			kind: 'plan',
			input: {},
			plan: 'x',
		});
		const withAsk = mainWith([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'ask_opened', ask: onlyHere },
		]);
		const { inputs } = planResync(
			withAsk,
			'vm1',
			snapshot({
				sessions: [{ ref: 'store/main', status: 'running', lastTurn: null }],
				asks: [{ id: 'ask-b', ref: 'store/main', at: 2, kind: 'plan', input: {}, plan: 'y' }],
			}),
		);

		expect(inputs).toContainEqual({ type: 'ask_closed', askId: 'vm1:ask-a' });
		expect(inputs).toContainEqual({
			type: 'ask_opened',
			ask: { id: 'vm1:ask-b', ref: REMOTE, at: 2, kind: 'plan', input: {}, plan: 'y' },
		});
	});
});

describe('the active set across a resync', () => {
	it('vm1 back, its snapshot without one active ref → every one kept, in order', () => {
		const main = mainWith([
			{ type: 'activate', ref: REMOTE },
			// Activated in an earlier run; the snapshot never had it.
			{ type: 'active_loaded', refs: [REMOTE, 'vm1:store/wrk9'] },
		]);
		const { inputs } = planResync(
			main,
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'running', lastTurn: null }] }),
		);
		const { state } = run([{ type: 'machine_resynced', id: 'vm1', inputs }], { start: main });

		expect(state.active).toEqual([REMOTE, 'vm1:store/wrk9']);
	});

	it('vm1 back running a session that is not active → stopped there', () => {
		const main = mainWith();
		const { inputs } = planResync(
			main,
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'running', lastTurn: null }] }),
		);
		const { state, effects } = run([{ type: 'machine_resynced', id: 'vm1', inputs }], {
			start: main,
		});

		expect(state.sessions[REMOTE]?.status).toBe('stopped');
		expect(effects).toContainEqual({ type: 'worker_stop', ref: REMOTE });
	});
});

describe('planResync keeps to its machine', () => {
	const REMOTE2 = 'vm2:store/main';
	const busy = (): State =>
		run([
			{ type: 'machines', machines: [VM1, { id: 'vm2', host: 'vm2', name: 'GPU box' }] },
			{
				type: 'worktrees',
				worktrees: [worktree('store/main'), worktree(REMOTE), worktree(REMOTE2)],
			},
			{ type: 'machine_resynced', id: 'vm1', inputs: [] },
			{ type: 'machine_resynced', id: 'vm2', inputs: [] },
			{ type: 'activate', ref: 'store/main' },
			{ type: 'session_started', ref: 'store/main' },
			{ type: 'session_started', ref: REMOTE2 },
			{
				type: 'ask_opened',
				ask: { id: 'ask-local', ref: 'store/main', at: 1, kind: 'plan', input: {}, plan: 'p' },
			},
			{
				type: 'ask_opened',
				ask: { id: 'vm2:ask-x', ref: REMOTE2, at: 1, kind: 'plan', input: {}, plan: 'q' },
			},
		]).state;

	it("this Mac's and another machine's sessions and asks → untouched by vm1's snapshot", () => {
		const { inputs } = planResync(busy(), 'vm1', snapshot());

		expect(inputs).toEqual([]);
	});

	it("the server's own held ask on a remote session → kept: it lives on the main", () => {
		const held = run(
			[
				{ type: 'session_started', ref: REMOTE },
				{
					type: 'ask_opened',
					ask: {
						id: 'held-1',
						ref: REMOTE,
						at: 1,
						kind: 'command',
						command: 'clear',
						text: '/clear',
					},
				},
			],
			{ start: mainWith() },
		).state;
		const { inputs } = planResync(
			held,
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'idle', lastTurn: null }] }),
		);

		expect(inputs.some((input) => input.type === 'ask_closed')).toBe(false);
	});

	it('an aside asked before the drop and gone there → failed, so it stops showing "asking"', () => {
		const asking = mainWith([{ type: 'session_started', ref: REMOTE }]);
		const withAside: State = {
			...asking,
			sessions: {
				...asking.sessions,
				[REMOTE]: {
					...asking.sessions[REMOTE]!,
					stream: [
						{
							id: 'aside-1',
							at: 5,
							kind: 'aside',
							question: 'why?',
							answer: null,
							status: 'asking',
						},
					],
				},
			},
		};
		const { inputs } = planResync(
			withAside,
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'idle', lastTurn: null }] }),
		);

		expect(inputs).toEqual([
			{
				type: 'aside_settled',
				ref: REMOTE,
				itemId: 'aside-1',
				question: 'why?',
				status: 'failed',
				answer: null,
			},
		]);
	});

	describe('a task session (kept out of the worktree order, so read from every session)', () => {
		const TASK_REF = `${REMOTE}#3`;
		const withTask = (inputs: Input[]): State =>
			run(
				[
					{
						type: 'worktrees',
						worktrees: [
							{
								...worktree(REMOTE),
								root: '/work/store',
								tasks: [
									{
										n: 3,
										id: 'a1b2c3',
										title: 'Fix the cart total',
										status: 'working',
										budget: { spent: 0 },
										rounds: { count: 1 },
										created: '2026-10-02T09:30:00Z',
										updated: '2026-10-02T09:30:00Z',
									},
								],
							},
						],
					},
					{ type: 'session_started', ref: TASK_REF },
					...inputs,
				],
				{ start: mainWith() },
			).state;

		it('running here, gone from the snapshot there → exited', () => {
			const state = withTask([]);

			expect(state.sessions[TASK_REF]?.status).not.toBe('stopped');

			const { inputs } = planResync(state, 'vm1', snapshot());

			expect(inputs).toEqual([{ type: 'worker_exited', ref: TASK_REF, error: null }]);
		});

		it('at work, or with words, a question or a sub-agent waiting → stopped, and said', () => {
			const state = withTask([]);
			const task = state.sessions[TASK_REF]!;

			for (const patch of [
				{ status: 'running' as const },
				{ queue: [{ id: 'q1', text: 'go on' }] as never },
				{ needsUser: { text: 'Should I push it?', at: 1 } },
				{ subagents: [{ taskId: 't1' }] as never },
			]) {
				const busy = {
					...state,
					sessions: { ...state.sessions, [TASK_REF]: { ...task, ...patch } },
				};

				expect(planResync(busy, 'vm1', snapshot()).inputs[0]).toEqual({
					type: 'worker_exited',
					ref: TASK_REF,
					error: expect.any(String),
				});
			}
		});

		it('an aside on it, gone there → failed', () => {
			const state = withTask([]);
			const task = state.sessions[TASK_REF]!;
			const asking: State = {
				...state,
				sessions: {
					...state.sessions,
					[TASK_REF]: {
						...task,
						stream: [
							{
								id: 'aside-2',
								at: 5,
								kind: 'aside',
								question: 'done?',
								answer: null,
								status: 'asking',
							},
						],
					},
				},
			};
			const { inputs } = planResync(
				asking,
				'vm1',
				snapshot({ sessions: [{ ref: 'store/main#3', status: 'idle', lastTurn: null }] }),
			);

			expect(inputs).toEqual([
				{
					type: 'aside_settled',
					ref: TASK_REF,
					itemId: 'aside-2',
					question: 'done?',
					status: 'failed',
					answer: null,
				},
			]);
		});
	});

	it('a session still starting there → left to its own start report', () => {
		const { inputs } = planResync(
			mainWith(),
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'starting', lastTurn: null }] }),
		);

		expect(inputs).toEqual([]);
	});

	it('idle there, the main thought it worked, no newer turn → an empty end, nothing to report', () => {
		const working = mainWith([
			{ type: 'session_started', ref: REMOTE },
			{ type: 'send', ref: REMOTE, text: 'go' },
		]);
		const { inputs, finished } = planResync(
			working,
			'vm1',
			snapshot({ sessions: [{ ref: 'store/main', status: 'idle', lastTurn: null }] }),
		);

		expect(inputs).toEqual([{ type: 'turn_ended', ref: REMOTE, costUsd: 0, text: '' }]);
		expect(finished).toEqual([]);
	});
});

describe('a workstream gone while the machine was out of reach', () => {
	const back = (snap: Snapshot, listed: string[]) => {
		const before = mainWith([
			{ type: 'activate', ref: REMOTE },
			{ type: 'set_mode', ref: REMOTE, mode: 'skip', by: 'page' },
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			{ type: 'worktrees', worktrees: listed.map(worktree) },
		]);

		return run(
			[{ type: 'machine_resynced', id: 'vm1', inputs: planResync(before, 'vm1', snap).inputs }],
			{ start: before },
		);
	};

	const startsOf = (effects: { type: string }[]) =>
		effects.filter(({ type }) => type === 'worker_start');

	it('removed and made again → never started with what the removed one was allowed', () => {
		const { state, effects } = back(
			snapshot({ gone: [{ id: 'g1', ref: 'store/main', movedTo: null }] }),
			[REMOTE],
		);

		expect(state.modes).toEqual({});
		expect(startsOf(effects)).toEqual([]);
	});

	it('renamed → starts under the new name, in its mode', () => {
		const { effects } = back(
			snapshot({ gone: [{ id: 'g1', ref: 'store/main', movedTo: 'store/cart' }] }),
			['vm1:store/cart'],
		);

		expect(startsOf(effects)).toEqual([
			expect.objectContaining({ ref: 'vm1:store/cart', mode: 'bypassPermissions' }),
		]);
	});
});
