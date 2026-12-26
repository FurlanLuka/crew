import { describe, expect, it } from 'bun:test';
import type { Input, PendingAsk, Session, State } from '../shared/protocol.js';
import { reduce } from './reducer.js';
import { run, worktree } from '../../test/support/reduce.js';

const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };
const REMOTE = 'vm1:store/main';
const QUESTION = { question: 'Which one?', header: 'Pick', multiSelect: false, options: [] };

// A main that knows vm1, connected, with one active idle session there and one inactive here.
const connected = (extra: Input[] = []): State =>
	run([
		{ type: 'machines', machines: [VM1] },
		{
			type: 'worktrees',
			worktrees: [worktree('store/main'), { ...worktree(REMOTE), label: 'store/main' }],
		},
		{ type: 'activate', ref: REMOTE },
		{ type: 'machine_resynced', id: 'vm1', inputs: [{ type: 'session_started', ref: REMOTE }] },
		...extra,
	]).state;

describe('machines', () => {
	it('config → each machine connecting, keyed by id', () => {
		const { state } = run([{ type: 'machines', machines: [VM1] }]);

		expect(state.machines.vm1).toMatchObject({ ...VM1, status: 'connecting', detail: null });
	});

	it('a rename from the file keeps the status', () => {
		const state = connected([{ type: 'machines', machines: [{ ...VM1, name: 'GPU box' }] }]);

		expect(state.machines.vm1).toMatchObject({ name: 'GPU box', status: 'connected' });
	});

	it('a machine gone from the file → its sessions leave, this Mac keeps its own', () => {
		const state = connected([{ type: 'machines', machines: [] }]);

		expect(state.order).toEqual(['store/main']);
		expect(state.machines).toEqual({});
	});
});

describe('a machine removed with words waiting for it', () => {
	const REMOVED: Input = { type: 'machines', machines: [] };

	it('words waiting for one of its tasks → told too', () => {
		const state = connected([]);
		const session = state.sessions[REMOTE];
		const task = `${REMOTE}#2`;

		if (!session) {
			throw new Error('the remote session is missing');
		}

		const queue = [{ id: 'q1', text: 'run the tests', at: 0 }] as unknown as Session['queue'];
		const { state: next } = reduce(
			{ ...state, sessions: { ...state.sessions, [task]: { ...session, ref: task, queue } } },
			{ seq: 99, at: 0, id: 'i99', input: REMOVED },
		);

		expect(next.machineNotice).toBe(`Removed ${VM1.name}. Messages waiting for it were dropped.`);
	});

	it('words waiting → dropped with its sessions, and the page is told', () =>
		expect(
			connected([
				{ type: 'machine_status', id: 'vm1', status: 'unreachable', detail: 'The link closed.' },
				{ type: 'send', ref: REMOTE, text: 'run the tests' },
				REMOVED,
			]).machineNotice,
		).toBe(`Removed ${VM1.name}. Messages waiting for it were dropped.`));

	it('nothing waiting → no notice', () => expect(connected([REMOVED]).machineNotice).toBeNull());
});

describe('what goes with a machine, and what its change could not do', () => {
	it("machines.json not saved → crew's reason on the page until dismissed; a newer one replaces it", () => {
		const { state } = run([
			{ type: 'machine_notice', text: 'That change to your machines was not saved: disk full.' },
			{ type: 'machine_notice', text: 'That change to your machines was not saved: busy.' },
		]);

		expect(state.machineNotice).toBe('That change to your machines was not saved: busy.');
		expect(
			run([{ type: 'dismiss_machine_notice' }], { start: state }).state.machineNotice,
		).toBeNull();
	});

	it("a machine removed → its sessions' modes go with it", () => {
		const skipped = connected([{ type: 'modes_loaded', modes: { [REMOTE]: { mode: 'skip' } } }]);
		const { state } = run([{ type: 'machines', machines: [] }], { start: skipped });

		expect(state.modes).toEqual({});
	});
});

describe('machine_status', () => {
	it('unreachable → recorded with why', () => {
		const state = connected([
			{ type: 'machine_status', id: 'vm1', status: 'unreachable', detail: 'Host vm1 not found.' },
		]);

		expect(state.machines.vm1).toMatchObject({
			status: 'unreachable',
			detail: 'Host vm1 not found.',
		});
	});

	it('connected is never taken from a status: only a resync makes it', () => {
		const state = run([
			{ type: 'machines', machines: [VM1] },
			{ type: 'machine_status', id: 'vm1', status: 'connected' },
		]).state;

		expect(state.machines.vm1?.status).toBe('connecting');
	});
});

describe('machine_resynced', () => {
	const offlineWithQueue = (): State =>
		connected([
			{ type: 'send', ref: REMOTE, text: 'refactor the router' },
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			{ type: 'send', ref: REMOTE, text: 'then run the tests' },
		]);

	it('a turn that ended out of reach → recorded, the queue head sent once', () => {
		const { state, effects } = run(
			[
				{
					type: 'machine_resynced',
					id: 'vm1',
					inputs: [
						{
							type: 'turn_ended',
							ref: REMOTE,
							costUsd: 0.2,
							text: 'Refactored.',
							turnId: 't1',
						},
					],
				},
			],
			{ start: offlineWithQueue() },
		);

		expect(state.machines.vm1?.status).toBe('connected');
		expect(state.sessions[REMOTE]).toMatchObject({
			status: 'running',
			lastTurnId: 't1',
			queue: [],
		});
		expect(effects.filter((effect) => effect.type === 'worker_send')).toEqual([
			{ type: 'worker_send', ref: REMOTE, text: 'then run the tests' },
		]);
	});

	it('nothing new there → connected, the waiting words go', () => {
		const idleOffline = connected([
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			{ type: 'send', ref: REMOTE, text: 'run the tests' },
		]);
		const { effects } = run([{ type: 'machine_resynced', id: 'vm1', inputs: [] }], {
			start: idleOffline,
		});

		expect(effects).toEqual([
			{ type: 'worker_send', ref: REMOTE, text: 'run the tests' },
			{ type: 'worker_set_mode', ref: REMOTE, mode: 'auto' },
		]);
	});

	it('a mode picked while its machine is out of reach → kept, never refused, and applied on reconnect', () => {
		const offline = connected([{ type: 'machine_status', id: 'vm1', status: 'unreachable' }]);
		const picked = run([{ type: 'set_mode', ref: REMOTE, mode: 'plan', by: 'page' }], {
			start: offline,
		});

		expect(picked.state.modes[REMOTE]).toEqual({ mode: 'plan' });
		expect(
			run([{ type: 'machine_resynced', id: 'vm1', inputs: [] }], { start: picked.state }).effects,
		).toContainEqual({ type: 'worker_set_mode', ref: REMOTE, mode: 'plan' });
	});

	it("a running session's mode → told again, so a switch the link dropped is put right", () => {
		const skipped = connected([
			{ type: 'modes_loaded', modes: { [REMOTE]: { mode: 'skip' } } },
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
		]);
		const { effects } = run([{ type: 'machine_resynced', id: 'vm1', inputs: [] }], {
			start: skipped,
		});

		expect(effects).toEqual([{ type: 'worker_set_mode', ref: REMOTE, mode: 'bypassPermissions' }]);
	});
});

describe('guardUnreachable', () => {
	const offline = (): State =>
		connected([
			{ type: 'machine_status', id: 'vm1', status: 'unreachable', detail: 'The link closed.' },
		]);

	it('words for a machine out of reach → queued; nothing sent', () => {
		const { state, effects } = run([{ type: 'send', ref: REMOTE, text: 'run the tests' }], {
			start: offline(),
		});

		expect(state.sessions[REMOTE]?.queue.map((message) => message.text)).toEqual(['run the tests']);
		expect(effects).toEqual([]);
	});

	it('anything else for it → refused with a notice on the session, nothing done', () => {
		const start = offline();

		for (const input of [
			{ type: 'interrupt', ref: REMOTE },
			{ type: 'dev_start', ref: REMOTE },
		] satisfies Input[]) {
			const { state, effects } = run([input], { start });

			expect(state.sessions[REMOTE]?.status).toBe(start.sessions[REMOTE]?.status);
			expect(state.sessions[REMOTE]?.stream.at(-1)).toMatchObject({
				kind: 'notice',
				text: 'Build box is out of reach right now: not done.',
			});
			expect(effects).toEqual([]);
		}
	});

	it('this Mac is never guarded', () => {
		const stopped = run(
			[
				{ type: 'activate', ref: 'store/main' },
				{ type: 'worker_exited', ref: 'store/main', error: null },
			],
			{ start: offline() },
		).state;
		const { effects } = run([{ type: 'send', ref: 'store/main', text: 'hello' }], {
			start: stopped,
		});

		expect(effects).toEqual([{ type: 'worker_start', ref: 'store/main', mode: 'auto' }]);
	});
});

describe('words waiting for a stopped session there', () => {
	it('sent while out of reach to a stopped session → on reconnect it is started, and its start sends them', () => {
		const offline = run([
			{ type: 'machines', machines: [VM1] },
			{ type: 'worktrees', worktrees: [{ ...worktree(REMOTE), label: 'store/main' }] },
			{ type: 'machine_resynced', id: 'vm1', inputs: [] },
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			// Activated while out of reach: added to the set, started once it is back.
			{ type: 'activate', ref: REMOTE },
			{ type: 'send', ref: REMOTE, text: 'run the tests' },
		]).state;
		const back = run([{ type: 'machine_resynced', id: 'vm1', inputs: [] }], { start: offline });

		// Once: the matching-up after the drain finds it starting already.
		expect(back.effects).toEqual([{ type: 'worker_start', ref: REMOTE, mode: 'auto' }]);

		const started = run([{ type: 'session_started', ref: REMOTE }], { start: back.state });

		expect(started.effects).toEqual([{ type: 'worker_send', ref: REMOTE, text: 'run the tests' }]);
	});

	it('a stopped session with a mode → started in it on reconnect, not told it again after', () => {
		const offline = run([
			{ type: 'machines', machines: [VM1] },
			{ type: 'worktrees', worktrees: [{ ...worktree(REMOTE), label: 'store/main' }] },
			{ type: 'machine_resynced', id: 'vm1', inputs: [] },
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			{ type: 'modes_loaded', modes: { [REMOTE]: { mode: 'plan' } } },
			{ type: 'activate', ref: REMOTE },
		]).state;
		const back = run([{ type: 'machine_resynced', id: 'vm1', inputs: [] }], { start: offline });

		expect(back.effects).toEqual([{ type: 'worker_start', ref: REMOTE, mode: 'plan' }]);
	});

	it('the session is not active → on reconnect it is not started; the words keep waiting', () => {
		const offline = run([
			{ type: 'machines', machines: [VM1] },
			{ type: 'worktrees', worktrees: [{ ...worktree(REMOTE), label: 'store/main' }] },
			{ type: 'machine_resynced', id: 'vm1', inputs: [] },
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			{ type: 'send', ref: REMOTE, text: 'run the tests' },
		]).state;
		const back = run([{ type: 'machine_resynced', id: 'vm1', inputs: [] }], { start: offline });

		expect(back.effects).toEqual([]);
		expect(back.state.sessions[REMOTE]?.status).toBe('stopped');
		expect(back.state.sessions[REMOTE]?.queue.map((message) => message.text)).toEqual([
			'run the tests',
		]);
	});
});

describe('answers to what the server holds, for a machine out of reach', () => {
	it('a yes to a held /clear there → refused with a notice, the ask kept', () => {
		const held = connected([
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
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
		]);
		const { state, effects } = run(
			[{ type: 'answer_command', askId: 'held-1', isApproved: true }],
			{
				start: held,
			},
		);

		expect(state.asks.map((ask) => ask.id)).toEqual(['held-1']);
		expect(effects).toEqual([]);
		expect(state.sessions[REMOTE]?.stream.at(-1)).toMatchObject({ kind: 'notice' });
	});

	const cases: [string, PendingAsk, Input][] = [
		[
			'a permission',
			{
				id: 'a1',
				ref: REMOTE,
				at: 1,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run git push',
				input: { command: 'git push' },
				suggestions: [],
			},
			{ type: 'answer_permission', askId: 'a1', decision: 'allow' },
		],
		[
			'a question answered',
			{ id: 'a1', ref: REMOTE, at: 1, kind: 'question', input: {}, questions: [QUESTION] },
			{ type: 'answer_question', askId: 'a1', answers: { 'Which one?': 'A' } },
		],
		[
			'a question declined',
			{ id: 'a1', ref: REMOTE, at: 1, kind: 'question', input: {}, questions: [QUESTION] },
			{ type: 'decline_question', askId: 'a1' },
		],
		[
			'a plan',
			{ id: 'a1', ref: REMOTE, at: 1, kind: 'plan', input: {}, plan: 'Do it.' },
			{ type: 'answer_plan', askId: 'a1', isApproved: true },
		],
		[
			'a held /clear',
			{ id: 'a1', ref: REMOTE, at: 1, kind: 'command', command: 'clear', text: '/clear' },
			{ type: 'answer_command', askId: 'a1', isApproved: true },
		],
	];

	for (const [what, ask, answer] of cases) {
		it(`${what} there, answered (${answer.type}) → refused with a notice, the ask kept, nothing resolved`, () => {
			const held = connected([
				{ type: 'ask_opened', ask },
				{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
			]);
			const { state, effects } = run([answer], { start: held });

			expect(state.asks.map((open) => open.id)).toEqual(['a1']);
			expect(effects).toEqual([]);
			expect(state.sessions[REMOTE]?.stream.at(-1)).toMatchObject({
				kind: 'notice',
				text: 'Build box is out of reach right now: not done.',
			});
		});
	}
});

describe('the order of the sessions', () => {
	it('this Mac first, then each machine; the setup session leads within one', () => {
		const { state } = run([
			{ type: 'machines', machines: [VM1] },
			{
				type: 'worktrees',
				worktrees: [
					{ ...worktree('vm1:setup'), isPinned: true },
					worktree('vm1:a/main'),
					worktree('b/main'),
					{ ...worktree('setup'), isPinned: true },
				],
			},
		]);

		expect(state.order).toEqual(['setup', 'b/main', 'vm1:setup', 'vm1:a/main']);
	});
});
