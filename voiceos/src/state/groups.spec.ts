import { describe, expect, it } from 'bun:test';
import type { Input, SessionGroup, State } from '../shared/protocol.js';
import { run, worktree } from '../../test/support/reduce.js';

const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };
const A = 'store/main';
const B = 'store/wrk1';
const C = 'admin/main';
const D = 'infra/main';
const R = 'vm1:store/wrk2';

const remoteWorktree = (ref: string) => ({ ...worktree(ref), label: ref.slice('vm1:'.length) });

// A main that knows vm1 (connected), with A, B, C, D here and R there, all active in that order.
const booted = (extra: Input[] = []): State =>
	run([
		{ type: 'machines', machines: [VM1] },
		{
			type: 'worktrees',
			worktrees: [worktree(A), worktree(B), worktree(C), worktree(D), remoteWorktree(R)],
		},
		{ type: 'machine_resynced', id: 'vm1', inputs: [] },
		...[A, B, C, D, R].map((ref): Input => ({ type: 'activate', ref })),
		...extra,
	]).state;

const create = (first: string, second: string, name = 'store'): Input => ({
	type: 'create_group',
	refs: [first, second],
	name,
});

const then = (state: State, inputs: Input[]): State => run(inputs, { start: state }).state;

const membersOf = (state: State): Record<string, string[]> =>
	Object.fromEntries(state.groups.map((group) => [group.name, group.refs]));

describe('create_group', () => {
	it('two loose sessions → a group of the two; the order of the sessions stays', () => {
		const state = booted([create(A, C)]);

		expect(state.groups).toEqual([{ id: 'g1', name: 'store', refs: [A, C] }]);
		expect(state.active).toEqual([A, B, C, D, R]);
	});

	it('the name is kept folded; ids go g1, g2', () => {
		const state = booted([create(A, B, '  my   store '), create(C, D, 'ops')]);

		expect(state.groups.map((group) => [group.id, group.name])).toEqual([
			['g1', 'my store'],
			['g2', 'ops'],
		]);
	});

	it('the second leaves its old group, which dissolves when one is left', () => {
		const state = booted([create(A, B), create(C, B, 'mixed')]);

		expect(membersOf(state)).toEqual({ mixed: [B, C] });
	});

	it('the second before the first in the order → the members in that order', () =>
		expect(membersOf(booted([create(C, A)]))).toEqual({ store: [A, C] }));

	it('the same session twice, an inactive one, a setup session, a grouped first one or no name → nothing', () => {
		const start = booted([create(A, B)]);
		const inactive = then(start, [{ type: 'deactivate', ref: D }]);

		expect(then(start, [create(C, C)]).groups).toBe(start.groups);
		expect(then(inactive, [create(C, D)]).groups).toBe(inactive.groups);
		expect(then(start, [create(C, 'setup')]).groups).toBe(start.groups);
		expect(then(start, [create(A, C)]).groups).toBe(start.groups);
		expect(then(start, [create(C, D, '   ')]).groups).toBe(start.groups);
	});

	it('a session on a machine out of reach is grouped like any other, and nothing is said or started', () => {
		const away = booted([{ type: 'machine_status', id: 'vm1', status: 'unreachable' }]);
		const result = run([create(A, R)], { start: away });

		expect(membersOf(result.state)).toEqual({ store: [A, R] });
		expect(result.effects).toEqual([]);
	});
});

describe('join, leave, rename, ungroup', () => {
	it('join → the group takes it, the order of the sessions stays; from another group, it leaves that one', () => {
		const start = booted([create(A, B), create(C, D, 'ops')]);
		const state = then(start, [{ type: 'join_group', id: 'g1', ref: R }]);

		expect(membersOf(state)).toEqual({ store: [A, B, R], ops: [C, D] });
		expect(state.active).toEqual([A, B, C, D, R]);

		expect(membersOf(then(start, [{ type: 'join_group', id: 'g1', ref: C }]))).toEqual({
			store: [A, B, C],
		});
	});

	it('join an unknown group, one it is in, or with an inactive or setup session → nothing', () => {
		const start = booted([create(A, B)]);
		const inactive = then(start, [{ type: 'deactivate', ref: C }]);

		expect(then(inactive, [{ type: 'join_group', id: 'g1', ref: C }]).groups).toBe(inactive.groups);
		expect(then(start, [{ type: 'join_group', id: 'g1', ref: 'setup' }]).groups).toBe(start.groups);

		expect(then(start, [{ type: 'join_group', id: 'g9', ref: C }]).groups).toBe(start.groups);
		expect(then(start, [{ type: 'join_group', id: 'g1', ref: A }]).groups).toBe(start.groups);
	});

	it('leave → it is loose; the last two → the group is gone', () => {
		const start = booted([create(A, B), { type: 'join_group', id: 'g1', ref: C }]);
		const left = then(start, [{ type: 'leave_group', ref: A }]);

		expect(membersOf(left)).toEqual({ store: [B, C] });
		expect(then(left, [{ type: 'leave_group', ref: B }]).groups).toEqual([]);
	});

	it('rename → a new name; an empty one keeps the old', () => {
		const start = booted([create(A, B)]);
		const nameAfter = (name: string) =>
			then(start, [{ type: 'rename_group', id: 'g1', name }]).groups[0]?.name;

		expect(nameAfter('shop')).toBe('shop');
		expect(nameAfter('  ')).toBe('store');
	});

	it('rename or ungroup an unknown group → nothing', () => {
		const start = booted([create(A, B)]);

		expect(then(start, [{ type: 'rename_group', id: 'g7', name: 'x' }]).groups).toBe(start.groups);
		expect(then(start, [{ type: 'ungroup', id: 'g7' }]).groups).toEqual(start.groups);
	});

	it('ungroup → no group', () =>
		expect(booted([create(A, B), { type: 'ungroup', id: 'g1' }]).groups).toEqual([]));
});

describe('every way a member leaves', () => {
	it('deactivated → out of its group; a group left with one dissolves; activated again → ungrouped', () => {
		const state = booted([
			create(A, B),
			{ type: 'deactivate', ref: B },
			{ type: 'activate', ref: B },
		]);

		expect(state.groups).toEqual([]);
	});

	it('its machine gone from machines.json → the same', () => {
		const state = booted([create(A, R), { type: 'machines', machines: [] }]);

		expect(state.groups).toEqual([]);
	});

	it('a machine out of reach → its sessions stay in their groups', () => {
		const state = booted([
			create(A, R),
			{ type: 'machine_status', id: 'vm1', status: 'unreachable' },
		]);

		expect(membersOf(state)).toEqual({ store: [A, R] });
	});
});

describe('tasks', () => {
	it('a task session is never active, so never grouped or joined', () => {
		const state = booted([
			{
				type: 'worktrees',
				worktrees: [A, B, C, D].map((ref) => ({ ...worktree(ref), tasks: [] })),
			},
			create(A, `${B}#2`),
			create(A, B),
			{ type: 'join_group', id: 'g1', ref: `${C}#2` },
		]);

		expect(membersOf(state)).toEqual({ store: [A, B] });
	});
});

describe('groups_loaded', () => {
	const saved = (id: string, refs: string[], name = id): SessionGroup => ({
		id,
		name,
		refs,
	});

	it('the saved groups; members no longer active dropped, a group left alone gone', () => {
		const state = booted([
			{ type: 'deactivate', ref: D },
			{
				type: 'groups_loaded',
				groups: [saved('g1', [A, B]), saved('g2', [C, D])],
			},
		]);

		expect(membersOf(state)).toEqual({ g1: [A, B] });
	});

	it('a group made since boot wins: a saved ref it holds is dropped, a saved id it uses renumbered', () => {
		const state = booted([
			create(A, B, 'new'),
			{
				type: 'groups_loaded',
				groups: [saved('g1', [B, C, D], 'old')],
			},
		]);

		expect(state.groups.map((group) => [group.id, group.name, group.refs])).toEqual([
			['g1', 'new', [A, B]],
			['g2', 'old', [C, D]],
		]);
	});
});
