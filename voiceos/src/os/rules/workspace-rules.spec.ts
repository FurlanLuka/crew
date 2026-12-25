import { describe, expect, it } from 'bun:test';
import { type Group, MAX_ORBIT } from './state.js';
import { actionSpec, pane, paneResult, workspace } from './test-factories.js';
import {
	backOf,
	closePane,
	focusGroup,
	groupKeyOf,
	openBeside,
	openGroup,
	paneOf,
	parkConfirmation,
	place,
	placeView,
	replacePane,
	setActive,
	setPaneErrors,
	updatePane,
} from './workspace-rules.js';

const slotOf = (tool: string): string => tool;

describe('openGroup', () => {
	it('a new view → becomes the centre, the old centre moves to orbit slot 1, and is active', () => {
		const before = workspace([[pane('a')]]);

		const { state, how } = openGroup(before, { groupId: 'gNew', key: 'k-new', pane: pane('b') });

		expect(how).toBe('new');
		expect(state.groups.map((g) => g.id)).toEqual(['gNew', 'g0']);
		expect(state.active).toBe('b');
	});

	it('the eleventh orbit group → the oldest is dropped and the new one is active', () => {
		const before = workspace(Array.from({ length: MAX_ORBIT + 1 }, (_, i) => [pane(`p${i}`)]));
		const oldest = before.groups.at(-1)?.id;

		const { state } = openGroup(before, { groupId: 'gNew', key: 'k-new', pane: pane('new') });

		expect(state.groups).toHaveLength(MAX_ORBIT + 1);
		expect(state.groups.map((g) => g.id)).not.toContain(oldest);
		expect(state.groups[0]?.id).toBe('gNew');
		expect(state.active).toBe('new');
	});

	it('the same view already in orbit → focused, not opened twice', () => {
		const before = workspace([[pane('a')], [pane('b')]]);

		const { state, how } = openGroup(before, { groupId: 'gNew', key: 'key-1', pane: pane('dup') });

		expect(how).toBe('focus');
		expect(state.groups.map((g) => g.id)).toEqual(['g1', 'g0']);
		expect(state.active).toBe('b');
	});

	it('the same view already in the centre → unchanged', () => {
		const before = workspace([[pane('a')]]);

		const { state, how } = openGroup(before, { groupId: 'gNew', key: 'key-0', pane: pane('dup') });

		expect(how).toBe('here');
		expect(state).toBe(before);
	});
});

describe('openBeside', () => {
	it('a second user → replaces the user pane in the same slot', () => {
		const before = workspace([[pane('table'), pane('kofi', { tool: 'user-profile' })]]);

		const state = openBeside(before, { pane: pane('chen', { tool: 'user-profile' }), slotOf });

		expect(state.groups[0]?.panes.map((p) => p.id)).toEqual(['table', 'chen']);
		expect(state.active).toBe('chen');
	});

	it('a third side pane kind → the oldest side pane goes; the main pane stays', () => {
		const before = workspace([
			[
				pane('table'),
				pane('kofi', { tool: 'user-profile' }),
				pane('act', { tool: 'user-activity' }),
			],
		]);

		const state = openBeside(before, { pane: pane('form', { tool: 'new-user-form' }), slotOf });

		expect(state.groups[0]?.panes.map((p) => p.id)).toEqual(['table', 'act', 'form']);
	});
});

describe('closePane', () => {
	it('a side pane → removed; the last remaining centre pane becomes active', () => {
		const before = workspace([
			[pane('table'), pane('kofi', { tool: 'user-profile' })],
			[pane('o')],
		]);

		const state = closePane(before, 'kofi');

		expect(state.groups[0]?.panes.map((p) => p.id)).toEqual(['table']);
		expect(state.active).toBe('table');
	});

	it('the main pane → the group closes and the newest orbit group comes back', () => {
		const before = workspace([[pane('table'), pane('kofi')], [pane('overview')], [pane('teams')]]);

		const state = closePane(before, 'table');

		expect(state.groups.map((g) => g.id)).toEqual(['g1', 'g2']);
		expect(state.active).toBe('overview');
	});

	it('a pane that is only in orbit → unchanged', () => {
		const before = workspace([[pane('a')], [pane('b')]]);

		expect(closePane(before, 'b')).toBe(before);
	});
});

describe('focusGroup / setActive', () => {
	it('an orbit group → moves to the centre with its main pane active', () => {
		const state = focusGroup(workspace([[pane('a')], [pane('b'), pane('c')]]), 'g1');

		expect(state.groups.map((g) => g.id)).toEqual(['g1', 'g0']);
		expect(state.active).toBe('b');
	});

	it('setActive on an orbit pane → ignored', () => {
		const before = workspace([[pane('a')], [pane('b')]]);

		expect(setActive(before, 'b').active).toBe('a');
	});
});

describe('place', () => {
	it.each([
		['replace with a centre source', 'replace', 'a', ['b']],
		['beside a centre source', 'beside', 'a', ['a', 'b']],
		['beside with no source (a root tool)', 'beside', null, ['b']],
	] as const)('%s → centre panes %j', (_name, placement, sourcePaneId, expected) => {
		const { state } = place(workspace([[pane('a')]]), {
			placement,
			sourcePaneId,
			pane: pane('b', { tool: 'other', args: { x: 1 } }),
			groupId: 'gNew',
			slotOf,
		});

		expect(state.groups[0]?.panes.map((p) => p.id)).toEqual([...expected]);
	});
});

describe('placeView', () => {
	const centre: Group = { id: 'g0', key: groupKeyOf('admins', {}), panes: [pane('a')] };
	const orbit: Group = { id: 'g1', key: groupKeyOf('overview', {}), panes: [pane('b')] };
	const before = { groups: [centre, orbit], active: 'a', pending: null };

	it.each([
		['a view not open yet → a new group, a step to undo', 'chart', ['gNew', 'g0', 'g1'], true],
		[
			'a view already in the centre → its main pane refreshed, no step',
			'admins',
			['g0', 'g1'],
			false,
		],
		['a view in orbit → focused and refreshed, a step', 'overview', ['g1', 'g0'], true],
	] as const)('%s', (_name, tool, groupIds, recordsStep) => {
		const fresh = pane('new', { tool, resultId: 'r-new', result: paneResult({ title: 'Fresh' }) });

		const placed = placeView(before, {
			placement: 'new',
			sourcePaneId: null,
			pane: fresh,
			groupId: 'gNew',
			slotOf,
		});

		expect(placed.state.groups.map((g) => g.id)).toEqual([...groupIds]);
		expect(placed.recordsStep).toBe(recordsStep);
		expect(placed.state.groups[0]?.panes[0]).toMatchObject({ resultId: 'r-new', stale: false });
	});
});

describe('placeView: a card replaced by a view that is open in orbit', () => {
	const group = (id: string, main: string, ...side: string[]): Group => ({
		id,
		key: groupKeyOf(main, {}),
		panes: [main, ...side].map((tool) => pane(`${id}-${tool}`, { tool })),
	});
	const before = {
		groups: [group('g0', 'task', 'servers'), group('g1', 'list'), group('g2', 'session')],
		active: 'g0-task',
		pending: null,
	};
	const replace = (sourcePaneId: string) =>
		placeView(before, {
			placement: 'replace',
			sourcePaneId,
			pane: pane('new', { tool: 'session', resultId: 'r-new' }),
			groupId: 'gNew',
			slotOf,
		});

	it('the main pane → that group comes forward with the fresh data, never a second copy; a step to undo', () => {
		const { state, recordsStep } = replace('g0-task');

		expect(state.groups.map((g) => g.id)).toEqual(['g2', 'g1']);
		expect(state.groups[0]?.panes).toMatchObject([{ id: 'g2-session', resultId: 'r-new' }]);
		expect(state.active).toBe('g2-session');
		expect(recordsStep).toBe(true);
	});

	it('a side pane → replaced where it is: the group is still about its main pane', () => {
		const { state } = replace('g0-servers');

		expect(state.groups.map((g) => g.id)).toEqual(['g0', 'g1', 'g2']);
		expect(state.groups[0]?.panes.map((p) => p.id)).toEqual(['g0-task', 'new']);
	});
});

describe('paneOf / parkConfirmation', () => {
	it('a loaded view and an id → a fresh pane, never stale', () => {
		const loaded = {
			tool: 'users-table',
			args: { role: 'admin' },
			resultId: 'r9',
			result: paneResult(),
		};

		expect(paneOf(loaded, 'p9')).toEqual({ id: 'p9', ...loaded, stale: false });
	});

	it.each([
		['on a centre pane → that pane becomes active', 'b', 'b'],
		['on a root action → the active pane stays', null, 'a'],
	] as const)('a confirmation %s', (_name, paneId, active) => {
		const before = workspace([[pane('a'), pane('b')]], 'a');
		const pending = {
			id: 'c1',
			paneId,
			resultId: null,
			action: actionSpec(),
			args: {},
			turnId: null,
		};

		const next = parkConfirmation(before, pending);

		expect(next.pending).toBe(pending);
		expect(next.active).toBe(active);
	});
});

describe('groupKeyOf', () => {
	it('the same args in another order, or with empty values → the same key', () => {
		expect(groupKeyOf('users-table', { role: 'admin', page: 1, team: null })).toBe(
			groupKeyOf('users-table', { page: 1, role: 'admin' }),
		);
	});
});

describe('replacePane: group keys', () => {
	it('the main pane replaced by a filtered view → the group is re-keyed, so asking for the original opens it fresh', () => {
		const before = { ...workspace([[pane('a', { args: { role: 'admin' } })]]) };
		before.groups[0] = {
			id: 'g0',
			key: groupKeyOf('users-table', { role: 'admin' }),
			panes: before.groups[0]?.panes ?? [],
		};

		const after = replacePane(
			before,
			'a',
			pane('b', { args: { role: 'admin', status: 'disabled' } }),
		);
		const { how } = openGroup(after, {
			groupId: 'gNew',
			key: groupKeyOf('users-table', { role: 'admin' }),
			pane: pane('c'),
		});

		expect(after.groups[0]?.key).toBe(
			groupKeyOf('users-table', { role: 'admin', status: 'disabled' }),
		);
		expect(how).toBe('new');
	});
});

describe('debug notes round 1', () => {
	it('groupKeyOf → ignores the page: page 2 of the admins is still the admins', () => {
		expect(groupKeyOf('users-table', { role: 'admin', page: 2 })).toBe(
			groupKeyOf('users-table', { role: 'admin', page: 1 }),
		);
		expect(groupKeyOf('users-table', { role: 'admin' })).not.toBe(
			groupKeyOf('users-table', { role: 'admin', status: 'disabled' }),
		);
	});

	it('replacePane on a pane that was not active → the new pane becomes active ("next page" makes the table active)', () => {
		const before = workspace([[pane('table'), pane('act', { tool: 'user-activity' })]], 'act');

		expect(replacePane(before, 'table', pane('table2')).active).toBe('table2');
	});

	it.each([
		['a group in orbit', workspace([[pane('a')], [pane('b')]]), { kind: 'focus', groupId: 'g1' }],
		[
			'no orbit, a side pane open',
			workspace([[pane('a'), pane('side')]], 'side'),
			{ kind: 'close', paneId: 'side' },
		],
		['nothing to go back to', workspace([[pane('a')]]), null],
	] as const)('backOf with %s → %j', (_name, state, expected) => {
		expect(backOf(state)).toEqual(expected);
	});
});

describe('groupKeyOf: paging fields', () => {
	it.each([
		['page 1 vs page 2', { role: 'admin', page: 1 }, { role: 'admin', page: 2 }, true],
		['cursor a vs cursor b', { role: 'admin', cursor: 'a' }, { role: 'admin', cursor: 'b' }, true],
		['admins vs disabled admins', { role: 'admin' }, { role: 'admin', status: 'disabled' }, false],
		[
			'admins page 2 vs viewers page 2',
			{ role: 'admin', page: 2 },
			{ role: 'viewer', page: 2 },
			false,
		],
	] as const)('%s → same key: %s', (_name, a, b, same) => {
		expect(groupKeyOf('users-table', a) === groupKeyOf('users-table', b)).toBe(same);
	});
});

describe('backOf: on the main pane', () => {
	it('main pane active, a side pane open, nothing in orbit → nowhere to go back to', () => {
		expect(backOf(workspace([[pane('a'), pane('side')]], 'a'))).toBeNull();
	});
});

describe('field errors on a pane', () => {
	const state = workspace([[pane('a'), pane('b')]]);

	it.each<[string, () => ReturnType<typeof setPaneErrors>, Record<string, string> | undefined]>([
		['set → on that pane', () => setPaneErrors(state, 'b', { email: 'Taken' }), { email: 'Taken' }],
		[
			'cleared → gone',
			() => setPaneErrors(setPaneErrors(state, 'b', { email: 'Taken' }), 'b', null),
			undefined,
		],
		[
			'the pane reloads with a new result → gone',
			() => updatePane(setPaneErrors(state, 'b', { email: 'Taken' }), 'b', { resultId: 'r9' }),
			undefined,
		],
		[
			'the pane only went stale → kept',
			() => updatePane(setPaneErrors(state, 'b', { email: 'Taken' }), 'b', { stale: true }),
			{ email: 'Taken' },
		],
		[
			'the pane is described again under the same result (its own report) → kept',
			() =>
				updatePane(setPaneErrors(state, 'b', { email: 'Taken' }), 'b', {
					result: paneResult({ title: 'Fresher' }),
					stale: false,
				}),
			{ email: 'Taken' },
		],
	])('%s', (_name, run, errors) => {
		expect(run().groups[0]?.panes[1]?.errors).toEqual(errors);
	});

	it('clearing a pane that has none → the same state', () => {
		expect(setPaneErrors(state, 'b', null)).toBe(state);
	});
});
