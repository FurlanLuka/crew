import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { REF, idleSession, permissionAsk, run, worktree } from '../../test/support/reduce.js';
import { dedupeEvents, diffStates } from './events.js';

const after = (start: State, inputs: Input[]): State => run(inputs, { start }).state;

describe('diffStates', () => {
	it('the same state → nothing', () => {
		const state = idleSession();

		expect(diffStates(state, state)).toEqual([]);
	});

	it('a send → its session changed', () => {
		const start = idleSession();

		expect(diffStates(start, after(start, [{ type: 'send', ref: REF, text: 'go' }]))).toEqual([
			{ type: 'session_changed', ref: REF },
		]);
	});

	it('a reply streaming in, or a notice added → session streamed, not changed', () => {
		const running = after(idleSession(), [{ type: 'send', ref: REF, text: 'go' }]);

		expect(
			diffStates(running, after(running, [{ type: 'text_delta', ref: REF, text: 'Thr' }])),
		).toEqual([{ type: 'session_streamed', ref: REF }]);
		expect(
			diffStates(running, after(running, [{ type: 'session_notice', ref: REF, text: 'Note.' }])),
		).toEqual([{ type: 'session_streamed', ref: REF }]);
	});

	it('the turn ending (its status too) → session changed only', () => {
		const running = after(idleSession(), [
			{ type: 'send', ref: REF, text: 'go' },
			{ type: 'text_delta', ref: REF, text: 'Done.' },
		]);

		expect(
			diffStates(
				running,
				after(running, [{ type: 'turn_ended', ref: REF, costUsd: 0, text: 'Done.' }]),
			),
		).toEqual([{ type: 'session_changed', ref: REF }]);
	});

	it('streamed and changed in one batch → changed alone', () =>
		expect(
			dedupeEvents([
				{ type: 'session_streamed', ref: REF },
				{ type: 'session_changed', ref: REF },
				{ type: 'session_streamed', ref: 'store/wrk1' },
			]),
		).toEqual([
			{ type: 'session_changed', ref: REF },
			{ type: 'session_streamed', ref: 'store/wrk1' },
		]));

	it('a worktree listing that says the same → nothing', () => {
		const start = idleSession();
		const polled = after(start, [
			{ type: 'worktrees', worktrees: [worktree(REF), worktree('store/wrk1')] },
		]);

		expect(diffStates(start, polled)).toEqual([]);
	});

	it('a new worktree → session added; gone → removed', () => {
		const start = idleSession();
		const grown = after(start, [
			{ type: 'worktrees', worktrees: [worktree(REF), worktree('store/wrk1'), worktree('a/b')] },
		]);

		expect(diffStates(start, grown)).toContainEqual({ type: 'session_added', ref: 'a/b' });
		expect(diffStates(grown, start)).toContainEqual({ type: 'session_removed', ref: 'a/b' });
	});

	it('an ask → opened, its session changed; closed → answered', () => {
		const start = idleSession();
		const asked = after(start, [{ type: 'ask_opened', ask: permissionAsk('ask-1') }]);
		const closed = after(asked, [{ type: 'ask_closed', askId: 'ask-1' }]);

		expect(diffStates(start, asked)).toEqual(
			expect.arrayContaining([
				{ type: 'ask_opened', askId: 'ask-1', ref: REF },
				{ type: 'session_changed', ref: REF },
			]),
		);
		expect(diffStates(asked, closed)).toContainEqual({
			type: 'ask_answered',
			askId: 'ask-1',
			ref: REF,
		});
	});

	it('a mode or a name → its session changed', () => {
		const start = idleSession();

		expect(
			diffStates(start, after(start, [{ type: 'set_mode', ref: REF, mode: 'plan', by: 'page' }])),
		).toContainEqual({ type: 'session_changed', ref: REF });
		expect(
			diffStates(start, after(start, [{ type: 'rename_session', ref: REF, name: 'Shop' }])),
		).toContainEqual({ type: 'session_changed', ref: REF });
	});

	it('a listing that says the same of a task → nothing for it; a new status → task changed', () => {
		const task = {
			n: 1,
			id: 'id1',
			title: 'T',
			status: 'working' as const,
			budget: { spent: 0 },
			rounds: { count: 0 },
			created: '',
			updated: '',
		};
		const listed = (status: 'working' | 'waiting'): Input => ({
			type: 'worktrees',
			worktrees: [{ ...worktree(REF), tasks: [{ ...task, status }] }, worktree('store/wrk1')],
		});
		const start = after(idleSession(), [listed('working')]);

		expect(diffStates(start, after(start, [listed('working')])).map((e) => e.type)).not.toContain(
			'task_changed',
		);
		expect(diffStates(start, after(start, [listed('waiting')]))).toContainEqual({
			type: 'task_changed',
			ref: `${REF}#1`,
			workstream: REF,
		});
	});

	it('a dev start → server changed', () => {
		const start = idleSession();

		expect(diffStates(start, after(start, [{ type: 'dev_start', ref: REF }]))).toContainEqual({
			type: 'server_changed',
			workstream: REF,
		});
	});

	it('a tool listed → tool changed', () => {
		const start = idleSession();
		const listed = after(start, [{ type: 'tools', tools: [{ id: 't1', name: 'T', prompt: 'p' }] }]);

		expect(diffStates(start, listed)).toEqual([{ type: 'tool_changed', id: 't1' }]);
	});

	it('a blocked call → denial opened, its session changed; dismissed → closed', () => {
		const start = idleSession();
		const denied = after(start, [{ type: 'denied', ref: REF, toolName: 'Bash', summary: 'rm' }]);
		const id = denied.denials[0]!.id;
		const dismissed = after(denied, [{ type: 'dismiss_denial', denialId: id }]);

		expect(diffStates(start, denied)).toEqual(
			expect.arrayContaining([
				{ type: 'denial_opened', denialId: id, ref: REF },
				{ type: 'session_changed', ref: REF },
			]),
		);
		expect(diffStates(denied, dismissed)).toContainEqual({
			type: 'denial_closed',
			denialId: id,
			ref: REF,
		});
	});

	it('a machine added → machine changed', () => {
		const start = idleSession();
		const added = after(start, [
			{ type: 'machines', machines: [{ id: 'vm1', host: 'h', name: 'Box' }] },
		]);

		expect(diffStates(start, added)).toContainEqual({ type: 'machine_changed', id: 'vm1' });
	});

	it('a color given or cleared → that session changed, alone', () => {
		const start = idleSession();
		const colored = after(start, [{ type: 'set_color', ref: REF, color: '#a98bff' }]);
		const changed = [{ type: 'session_changed', ref: REF }];

		expect(diffStates(start, colored)).toEqual(changed as never);
		expect(
			diffStates(colored, after(colored, [{ type: 'set_color', ref: REF, color: null }])),
		).toEqual(changed as never);
	});

	it('another usage number, or a notice → status changed; the same usage again, or a reply → nothing', () => {
		const usage = (sevenDay: number): Input => ({
			type: 'limits',
			limits: { fiveHour: 10, sevenDay, resetsAt: null },
		});
		const start = after(idleSession(), [usage(40)]);
		const changed = { type: 'status_changed' } as const;

		expect(diffStates(start, after(start, [usage(41)]))).toEqual([changed]);
		expect(diffStates(start, after(start, [usage(40)]))).toEqual([]);
		expect(
			diffStates(start, after(start, [{ type: 'text_delta', ref: REF, text: 'Hi' }])),
		).not.toContainEqual(changed);
		expect(
			diffStates(start, after(start, [{ type: 'machine_notice', text: 'Not saved.' }])),
		).toEqual([changed]);
	});

	it('the active order moved → active changed, even with no session of its own changing; a reply → not', () => {
		const start = after(idleSession(), [{ type: 'activate', ref: 'store/wrk1' }]);
		const moved = { ...start, active: [...start.active].reverse() };

		expect(diffStates(start, after(start, [{ type: 'deactivate', ref: REF }]))).toContainEqual({
			type: 'active_changed',
		});
		expect(diffStates(start, moved)).toEqual([{ type: 'active_changed' }]);
		expect(
			diffStates(start, after(start, [{ type: 'text_delta', ref: REF, text: 'Hi' }])),
		).not.toContainEqual({ type: 'active_changed' });
	});

	it('a new server list → server changed; the same list again → nothing', () => {
		const listed = (state: 'running' | 'died'): Input => ({
			type: 'dev_servers',
			ref: REF,
			servers: [{ name: 'api', port: 1, url: null, state, detail: null }],
			isSettled: true,
		});
		const start = after(idleSession(), [listed('running')]);

		expect(diffStates(start, after(start, [listed('running')]))).toEqual([]);
		expect(diffStates(start, after(start, [listed('died')]))).toEqual([
			{ type: 'server_changed', workstream: REF },
		]);
	});

	it('a secret ask → the asked session changed too', () => {
		const start = idleSession();
		const asked = after(start, [
			{
				type: 'ask_opened',
				ask: {
					id: 's1',
					ref: REF,
					at: 1,
					kind: 'secret',
					to: 'store/wrk1',
					fromLabel: 'a',
					toLabel: 'b',
					what: 'KEY',
					requestId: 'r1',
				},
			},
		]);

		expect(diffStates(start, asked)).toContainEqual({ type: 'session_changed', ref: 'store/wrk1' });
	});

	it('activate → its session changed', () => {
		const start = idleSession();

		expect(
			diffStates(start, after(start, [{ type: 'activate', ref: 'store/wrk1' }])),
		).toContainEqual({ type: 'session_changed', ref: 'store/wrk1' });
	});

	it('a task gone from the listing, and a remote task → task changed with its full ref', () => {
		const task = {
			n: 1,
			id: 'id1',
			title: 'T',
			status: 'working' as const,
			budget: { spent: 0 },
			rounds: { count: 0 },
			created: '',
			updated: '',
		};
		const remote = 'vm1:store/main';
		const listed = (tasks: (typeof task)[]): Input => ({
			type: 'worktrees',
			worktrees: [
				{ ...worktree(REF), tasks },
				worktree('store/wrk1'),
				{ ...worktree(remote), tasks },
			],
		});
		const start = after(idleSession(), [
			{ type: 'machines', machines: [{ id: 'vm1', host: 'h', name: 'Box' }] },
			listed([]),
		]);
		const withTask = after(start, [listed([task])]);

		expect(diffStates(start, withTask)).toContainEqual({
			type: 'task_changed',
			ref: `${remote}#1`,
			workstream: remote,
		});
		expect(diffStates(withTask, after(withTask, [listed([])]))).toContainEqual({
			type: 'task_changed',
			ref: `${REF}#1`,
			workstream: REF,
		});
	});
});
