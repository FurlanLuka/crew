import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { run, worktree } from '../../test/support/reduce.js';

const REF = 'store-front/main';
const VIOLET = '#a98bff';
const TEAL = '#3fc6c6';

const start = (): State =>
	run([
		{ type: 'machines', machines: [{ id: 'vm1', host: 'vm1', name: 'Box' }] },
		{ type: 'worktrees', worktrees: [worktree(REF), { ...worktree('setup'), isPinned: true }] },
	]).state;

const colorsAfter = (...inputs: Input[]) => run(inputs, { start: start() }).state.colors;

describe('set_color', () => {
	it('given, changed, cleared → kept as said; deactivating keeps it', () => {
		const given: Input = { type: 'set_color', ref: REF, color: VIOLET };

		expect(colorsAfter(given)).toEqual({ [REF]: VIOLET });
		expect(colorsAfter(given, { type: 'set_color', ref: REF, color: TEAL })).toEqual({
			[REF]: TEAL,
		});
		expect(colorsAfter(given, { type: 'set_color', ref: REF, color: null })).toEqual({});
		expect(
			colorsAfter(given, { type: 'activate', ref: REF }, { type: 'deactivate', ref: REF }),
		).toEqual({ [REF]: VIOLET });
	});

	it.each([
		['no color', REF, 'red'],
		['Setup', 'setup', VIOLET],
		['a task', `${REF}#1`, VIOLET],
		['a session there is none of', 'gone/main', VIOLET],
	])('%s → nothing changes', (_name, ref, color) =>
		expect(colorsAfter({ type: 'set_color', ref, color })).toEqual({}),
	);
});

describe('colors_loaded', () => {
	it('one given since boot wins; a machine out of reach keeps its own, an unknown one does not', () =>
		expect(
			colorsAfter(
				{ type: 'set_color', ref: REF, color: TEAL },
				{
					type: 'colors_loaded',
					colors: { [REF]: VIOLET, 'vm1:signals/main': VIOLET, 'gpu:signals/main': VIOLET },
				},
			),
		).toEqual({ [REF]: TEAL, 'vm1:signals/main': VIOLET }));

	it('a machine removed → its colors go', () =>
		expect(
			colorsAfter(
				{ type: 'colors_loaded', colors: { 'vm1:signals/main': VIOLET, [REF]: TEAL } },
				{ type: 'machines', machines: [] },
			),
		).toEqual({ [REF]: TEAL }));
});
