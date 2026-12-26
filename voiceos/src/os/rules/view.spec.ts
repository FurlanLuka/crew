import { describe, expect, it } from 'bun:test';
import { EMPTY_WORKSPACE } from './state.js';
import { actionSpec, pane, paneResult, workspace } from './test-factories.js';
import { observedScreenOf, paneTextsOf, screenOf, toWorkspaceView } from './view.js';

describe('screenOf', () => {
	it('an empty workspace → no panes, no orbit, nothing pending', () => {
		expect(JSON.stringify(screenOf(EMPTY_WORKSPACE))).toBe(
			'{"centre":[],"orbit":[],"pendingConfirmation":null}',
		);
	});

	it('a centre, a stale side pane, an orbit and a pending confirmation → the exact JSON Jev and Omnio read', () => {
		const state = {
			...workspace(
				[
					[
						pane('a', { result: paneResult({ title: 'Admins', context: { rows: ['Kofi'] } }) }),
						pane('b', {
							stale: true,
							result: paneResult({ title: 'Kofi Mensah', context: { id: 'u_3' } }),
						}),
					],
					[pane('c', { result: paneResult({ title: 'Overview' }) })],
				],
				'a',
			),
			pending: {
				id: 'c1',
				paneId: 'b',
				resultId: 'r-b',
				action: actionSpec({ confirm: 'Disable Kofi?' }),
				args: {},
				turnId: null,
			},
		};

		expect(JSON.stringify(screenOf(state))).toBe(
			'{"centre":[{"pane":"Admins","active":true,"context":{"rows":["Kofi"]}},' +
				'{"pane":"Kofi Mensah","active":false,"stale":true,"context":{"id":"u_3"}}],' +
				'"orbit":["Overview"],"pendingConfirmation":"Disable Kofi?"}',
		);
	});

	it('what lately went on in a pane → for the voice’s screen, never this one', () => {
		const state = workspace([[pane('a', { result: paneResult({ observed: ['It said: done'] }) })]]);

		expect(JSON.stringify(screenOf(state))).not.toContain('It said');
		expect(observedScreenOf(state).centre[0]?.observed).toEqual(['It said: done']);
	});

	it('an orbit group with no panes → an empty title, never a missing entry', () => {
		const state = {
			...workspace([[pane('a')]]),
			groups: [...workspace([[pane('a')]]).groups, { id: 'g9', key: 'k', panes: [] }],
		};

		expect(screenOf(state).orbit).toEqual(['']);
	});
});

describe('toWorkspaceView: field errors', () => {
	it('a pane with errors from its last save → on its view pane; others carry none', () => {
		const state = workspace([[pane('a'), pane('b', { errors: { email: 'Taken' } })]]);

		const panes = toWorkspaceView({ state, roots: [], canUndo: false, historyDepth: 0 }).groups[0]
			?.panes;

		expect(panes?.map((p) => p.errors)).toEqual([undefined, { email: 'Taken' }]);
	});
});

describe('paneTextsOf', () => {
	it("panes with a text → the active one first, an empty one left out, none of it on the models' screen", () => {
		const titled = (title: string, text: string) => ({ result: paneResult({ title, text }) });
		const state = workspace(
			[
				[
					pane('a', titled('Admins', 'first')),
					pane('b', titled('Session', 'second')),
					pane('c', titled('Empty', '  ')),
				],
			],
			'b',
		);

		expect(paneTextsOf(state)).toEqual([
			{ pane: 'Session', text: 'second' },
			{ pane: 'Admins', text: 'first' },
		]);
		expect(JSON.stringify(screenOf(state))).not.toContain('second');
	});
});
