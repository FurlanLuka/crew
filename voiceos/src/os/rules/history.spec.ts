import { describe, expect, it } from 'bun:test';
import {
	type HistoryEntry,
	MAX_HISTORY,
	planUndo,
	pruneToTools,
	pushHistory,
	retainedResultIds,
} from './history.js';
import { actionSpec, pane, workspace } from './test-factories.js';

const entry = (overrides: Partial<HistoryEntry> = {}): HistoryEntry => ({
	state: workspace([[pane('a')]]),
	undo: null,
	irreversible: false,
	label: 'Open the admins',
	...overrides,
});

describe('planUndo', () => {
	it('no history → NOTHING_TO_UNDO', () => {
		expect(planUndo([])).toEqual({ status: 'refused', code: 'NOTHING_TO_UNDO', label: null });
	});

	it('the last step changed data with no undo → IRREVERSIBLE, and it does not step past it', () => {
		const history = [
			entry({ label: 'Open' }),
			entry({ label: 'Send a password reset', irreversible: true }),
		];

		expect(planUndo(history)).toEqual({
			status: 'refused',
			code: 'IRREVERSIBLE',
			label: 'Send a password reset',
		});
	});

	it('a reversible last step → that entry, and the rest of the history', () => {
		const first = entry({ label: 'first' });
		const last = entry({ label: 'last', undo: { tool: 'update-user', args: { id: 'u_1' } } });

		expect(planUndo([first, last])).toEqual({ status: 'undo', entry: last, rest: [first] });
	});
});

describe('pruneToTools', () => {
	const names = new Set(['users-table']);
	const table = pane('a');
	const profile = pane('b', { tool: 'user-profile' });

	it.each([
		['a side pane whose tool is gone', [[table, profile]], 'b', ['a'], 'a'],
		['a main pane whose tool is gone → its whole group', [[profile], [table]], 'b', ['a'], 'a'],
		['every pane gone', [[profile]], 'b', [], null],
		['the active pane survives', [[table, profile]], 'a', ['a'], 'a'],
	] as const)(
		'%s → the panes left and the active one',
		(_name, groups, active, left, nowActive) => {
			const { state } = pruneToTools({
				state: workspace(
					groups.map((g) => [...g]),
					active,
				),
				history: [],
				names,
			});

			expect(state.groups.flatMap((g) => g.panes.map((p) => p.id))).toEqual([...left]);
			expect(state.active).toBe(nowActive);
		},
	);

	it('a pending confirmation on a pane that is gone → dropped; one on a root action → kept', () => {
		const onPane = {
			id: 'c1',
			paneId: 'b',
			resultId: 'r-b',
			action: actionSpec(),
			args: {},
			turnId: null,
		};
		const onRoot = { ...onPane, paneId: null, resultId: null };
		const prune = (pending: typeof onPane | typeof onRoot) =>
			pruneToTools({
				state: { ...workspace([[table, profile]]), pending },
				history: [],
				names,
			}).state.pending;

		expect(prune(onPane)).toBeNull();
		expect(prune(onRoot)).toEqual(onRoot);
	});

	it('history → snapshots pruned too; a step whose undo tool is gone becomes irreversible', () => {
		const kept = entry({
			state: workspace([[table, profile]]),
			undo: { tool: 'users-table', args: {} },
		});
		const lost = entry({ undo: { tool: 'update-user', args: {} } });

		const { history } = pruneToTools({ state: workspace([]), history: [kept, lost], names });

		expect(history[0]?.state.groups[0]?.panes.map((p) => p.id)).toEqual(['a']);
		expect(history[0]).toMatchObject({ undo: { tool: 'users-table' }, irreversible: false });
		expect(history[1]).toMatchObject({ undo: null, irreversible: true });
	});
});

describe('pushHistory / retainedResultIds', () => {
	it(`past ${MAX_HISTORY} entries → the oldest is dropped`, () => {
		const history = Array.from({ length: MAX_HISTORY }, (_, i) => entry({ label: String(i) }));

		const next = pushHistory(history, entry({ label: 'new' }));

		expect(next).toHaveLength(MAX_HISTORY);
		expect(next[0]?.label).toBe('1');
		expect(next.at(-1)?.label).toBe('new');
	});

	it('retained ids → the live view plus every snapshot, once each', () => {
		const live = workspace([[pane('a'), pane('b')]]);
		const history = [entry({ state: workspace([[pane('a'), pane('old')]]) })];

		expect(retainedResultIds(live, history).sort()).toEqual(['r-a', 'r-b', 'r-old']);
	});
});
