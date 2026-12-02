import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { REF, idleSession, permissionAsk, run, worktree } from '../../test/support/reduce.js';
import { diffStates } from './events.js';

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
});
