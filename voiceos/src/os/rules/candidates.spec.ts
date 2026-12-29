import { describe, expect, it } from 'bun:test';
import { candidatesOf, confirmTextOf, suggestionsOf } from './candidates.js';
import { OPEN_BY_NAME } from '../../shared/os-protocol.js';
import { isOneRequest } from './decide.js';
import { groupKeyOf } from './workspace-rules.js';
import { actionSpec, pane, paneResult, workspace } from './test-factories.js';

const roots = [
	actionSpec({
		id: 'admins',
		label: 'Show me the admins',
		tool: 'users-table',
		placement: 'new',
		args: { role: 'admin' },
	}),
	actionSpec({ id: 'overview', label: 'Give me an overview', tool: 'overview', placement: 'new' }),
];

const centre = [
	pane('table', {
		tool: 'users-table',
		args: { role: 'admin' },
		result: paneResult({
			actions: [
				actionSpec({ id: 'next', label: 'Next page' }),
				actionSpec({ id: 'any', label: 'Open a user', suggest: false }),
			],
		}),
	}),
	pane('kofi', {
		tool: 'user-profile',
		result: paneResult({
			title: 'Kofi Mensah',
			spokenTitle: 'Kofi',
			actions: [actionSpec({ id: 'disable', label: 'Disable Kofi', destructive: true })],
		}),
	}),
];

describe('candidatesOf', () => {
	it.each([
		['from the person → a yes and a no, first', 'transcript', ['offer_yes', 'offer_no']],
		["from the voice model's wording → only the no", 'model_request', ['offer_no']],
	] as const)('an offer waiting, %s', (_name, source, keys) => {
		const candidates = candidatesOf({
			state: workspace([centre]),
			roots,
			canUndo: false,
			source,
			offer: 'Next page',
		});

		expect(candidates.slice(0, keys.length).map((c) => c.key)).toEqual([...keys]);
		expect(candidates[0]?.label).toContain('(Next page)');
	});

	it("a pane's own close action → grouped with the built-in close of that pane, so a tie is never asked about", () => {
		const closing = pane('kofi', {
			result: paneResult({ actions: [actionSpec({ id: 'close', tool: '@close' })] }),
		});
		const state = { ...workspace([[closing]]), active: 'kofi' };

		const candidates = candidatesOf({ state, roots, canUndo: false, source: 'typed' });

		expect(candidates.find((c) => c.key === 'kofi.close')?.group).toBe('close:kofi');
		expect(candidates.find((c) => c.key === 'builtin.close')?.group).toBe('close:kofi');
	});

	describe('a card that waits in orbit', () => {
		const totals = { tool: 'task', args: { ref: 'store-front/main#7' } };
		const main = 'main';
		const side = 'side';

		/** Whether a near-tie between this action and going back to the card is one request */
		const isOne = (spec: Parameters<typeof actionSpec>[0], from: string | null) => {
			const action = actionSpec({ id: 'open', ...totals, ...spec });
			const on = (id: string) =>
				pane(id, { result: paneResult({ actions: from === id ? [action] : [] }) });
			const placed = workspace([[on(main), on(side)], [pane('totals', totals)]]);
			const state = {
				...placed,
				groups: placed.groups.map((group, index) =>
					index === 1 ? { ...group, key: groupKeyOf(totals.tool, totals.args) } : group,
				),
			};
			const candidates = candidatesOf({
				state,
				roots: from === null ? [action] : [],
				canUndo: false,
				source: 'transcript',
			});
			const opening = candidates.find((c) => c.key === `${from ?? 'root'}.open`);
			const back = candidates.find((c) => c.kind === 'focus');

			return opening && back ? isOneRequest(opening, back) : null;
		};

		it.each([
			['opened as a new group', { placement: 'new' }, main, true],
			['opened from anywhere', { placement: 'new' }, null, true],
			['opened by its name', { placement: 'new', tool: 'find', group: OPEN_BY_NAME }, null, true],
			['in place of the main card', { placement: 'replace' }, main, true],
			['in place of a side card', { placement: 'replace' }, side, false],
			['beside', { placement: 'beside' }, main, false],
			['another card', { placement: 'new', args: { ref: 'store-front/main#8' } }, main, false],
			[
				'with something still to be said',
				{ placement: 'new', params: { status: { type: 'text' } } },
				main,
				false,
			],
		] as const)('%s → one request with going back to it: %p', (_name, spec, from, want) => {
			expect(isOne(spec, from)).toBe(want);
		});

		it('two cards in orbit → never one request', () => {
			const candidates = candidatesOf({
				state: workspace([[pane('a')], [pane('b')], [pane('c')]]),
				roots: [],
				canUndo: false,
				source: 'transcript',
			});
			const [first, second] = candidates.filter((c) => c.kind === 'focus');

			expect(first && second && isOneRequest(first, second)).toBe(false);
		});
	});

	it('no offer → no offer options', () => {
		const keys = candidatesOf({
			state: workspace([centre]),
			roots,
			canUndo: false,
			source: 'typed',
		}).map((c) => c.key);

		expect(keys.filter((k) => k.startsWith('offer'))).toEqual([]);
	});

	it('a pending confirmation from a transcript → both confirm options first', () => {
		const state = {
			...workspace([centre]),
			pending: {
				id: 'c1',
				paneId: 'kofi',
				resultId: 'r-kofi',
				action: actionSpec({ label: 'Disable Kofi' }),
				args: {},
				turnId: 't1',
			},
		};

		const keys = candidatesOf({ state, roots, canUndo: false, source: 'transcript' }).map(
			(c) => c.key,
		);

		expect(keys.slice(0, 2)).toEqual(['confirm_yes', 'confirm_no']);
	});

	it("Omnio's own request text → no confirm_yes, so a model can never say yes for the person", () => {
		const state = {
			...workspace([centre]),
			pending: {
				id: 'c1',
				paneId: 'kofi',
				resultId: 'r-kofi',
				action: actionSpec(),
				args: {},
				turnId: 't1',
			},
		};

		const keys = candidatesOf({ state, roots, canUndo: false, source: 'model_request' }).map(
			(c) => c.key,
		);

		expect(keys).not.toContain('confirm_yes');
		expect(keys).toContain('confirm_no');
	});

	it('orbit panes offer only "go back"; centre actions carry their pane and result ids', () => {
		const state = workspace([
			centre,
			[pane('ov', { result: paneResult({ spokenTitle: 'the overview' }) })],
		]);

		const candidates = candidatesOf({ state, roots, canUndo: true, source: 'typed' });

		expect(candidates.find((c) => c.key === 'kofi.disable')).toMatchObject({
			paneId: 'kofi',
			resultId: 'r-kofi',
		});
		expect(candidates.find((c) => c.key === 'focus.g1')?.label).toBe(
			'Go back to the overview (in orbit)',
		);
		expect(candidates.some((c) => c.key.startsWith('ov.'))).toBe(false);
		expect(candidates.map((c) => c.key)).toContain('builtin.undo');
	});
});

describe('suggestionsOf', () => {
	it('the active side pane → its actions first, then the main pane, built-ins, then roots not already in the centre', () => {
		const state = { ...workspace([centre]), active: 'kofi' };
		state.groups[0] = { id: 'g0', key: 'users-table:[["role","admin"]]', panes: centre };

		const labels = suggestionsOf({ state, roots, canUndo: true }).map((s) => s.label);

		expect(labels).toEqual([
			'Disable Kofi',
			'Next page',
			'Close Kofi',
			'Undo that',
			'Give me an overview',
		]);
	});
});

describe('suggestionsOf: what a chip runs', () => {
	it('every chip names a candidate Jev could pick → clicking it runs exactly that, with what it was made for', () => {
		const state = { ...workspace([centre, [pane('orbit')]]), active: 'kofi' };

		const chips = suggestionsOf({ state, roots, canUndo: true });
		const keys = new Set(
			candidatesOf({ state, roots, canUndo: true, source: 'click' }).map((c) => c.key),
		);

		expect(chips.filter((s) => !keys.has(s.key))).toEqual([]);
		expect(chips.map((s) => [s.key, s.stamp])).toContainEqual(['builtin.close', 'kofi']);
		expect(chips.find((s) => s.from === 'pane')?.stamp).toBe('r-kofi');
	});

	it('a confirmation waiting → Yes and No carry its id', () => {
		const state = {
			...workspace([centre]),
			pending: {
				id: 'c1',
				paneId: 'kofi',
				resultId: 'r-kofi',
				action: actionSpec(),
				args: {},
				turnId: 't1',
			},
		};

		expect(suggestionsOf({ state, roots, canUndo: true }).map((s) => [s.key, s.stamp])).toEqual([
			['confirm_yes', 'c1'],
			['confirm_no', 'c1'],
		]);
	});
});

describe('suggestionsOf: pending confirmation', () => {
	it('a confirmation waiting → only Yes and No, cancel', () => {
		const state = {
			...workspace([centre]),
			pending: {
				id: 'c1',
				paneId: 'kofi',
				resultId: 'r-kofi',
				action: actionSpec({ destructive: true }),
				args: {},
				turnId: 't1',
			},
		};

		expect(suggestionsOf({ state, roots, canUndo: true }).map((s) => s.label)).toEqual([
			'Yes',
			'No, cancel',
		]);
	});

	it('labels with a trailing hint for Jev → chips without it', () => {
		const state = workspace([
			[
				pane('t', {
					result: paneResult({ actions: [actionSpec({ label: 'Open Kofi Mensah (row 3)' })] }),
				}),
			],
		]);

		expect(suggestionsOf({ state, roots: [], canUndo: false })[0]?.label).toBe('Open Kofi Mensah');
	});

	it('an action with a hint → Jev reads the hint, the chip does not', () => {
		const action = actionSpec({ id: 'open', label: 'Open Kofi Mensah', hint: 'row 3' });
		const state = workspace([[pane('t', { result: paneResult({ actions: [action] }) })]]);

		const candidate = candidatesOf({ state, roots: [], canUndo: false, source: 'typed' }).find(
			(c) => c.key === 't.open',
		);
		const chip = suggestionsOf({ state, roots: [], canUndo: false })[0];

		expect(candidate?.label).toBe('[Admins] Open Kofi Mensah (row 3)');
		expect(chip?.label).toBe('Open Kofi Mensah');
	});
});

describe('confirmTextOf', () => {
	it.each([
		['an entity on screen, written before hints', '{id}', { id: 'u_11' }, 'Diego Ruiz'],
		['an entity with a spoken label', '{id}', { id: 'u_12' }, 'Ana Lima'],
		['a record id not on screen', '{id}', { id: 'u_0042' }, 'this one'],
		['a record reference by another name', '{userId}', { userId: 'u_0042' }, 'this one'],
		['a plain value', '{role}', { role: 'admin' }, 'admin'],
		['a number', '{page}', { page: 3 }, '3'],
		['no value', '{id}', {}, 'this one'],
	] as const)('%s → %s', (_name, slot, args, said) => {
		expect(
			confirmTextOf(`Disable ${slot}? They'll be signed out.`, args, [
				{ id: 'u_11', label: 'Diego Ruiz (row 4)' },
				{ id: 'u_12', label: 'Ana Lima, Sales (match 2)', spoken: 'Ana Lima' },
			]),
		).toBe(`Disable ${said}? They'll be signed out.`);
	});
});

describe('candidatesOf: back and close everything', () => {
	it('with a group in orbit → a back built-in in the same merge group as focusing it, and close everything', () => {
		const state = workspace([
			centre,
			[pane('ov', { result: paneResult({ spokenTitle: 'the overview' }) })],
		]);

		const candidates = candidatesOf({ state, roots, canUndo: false, source: 'typed' });

		expect(candidates.find((c) => c.key === 'builtin.back')).toMatchObject({
			group: 'focus:g1',
			label: 'Go back, to where I was before (the overview)',
		});
		expect(candidates.find((c) => c.key === 'focus.g1')?.group).toBe('focus:g1');
		expect(candidates.map((c) => c.key)).toContain('builtin.close_all');
	});
});

describe('suggestionsOf: close everything', () => {
	it.each([
		['one group', 1, false],
		['two groups', 2, true],
	] as const)('%s → close everything chip: %s', (_name, groups, shown) => {
		const state = workspace(Array.from({ length: groups }, (_, i) => [pane(`p${i}`)]));

		expect(
			suggestionsOf({ state, roots: [], canUndo: false }).some(
				(s) => s.label === 'Close everything',
			),
		).toBe(shown);
	});

	it('a single view with nothing behind it → back is still offered, so "go back" gets a plain answer', () => {
		const keys = candidatesOf({
			state: workspace([[pane('a')]]),
			roots,
			canUndo: false,
			source: 'typed',
		}).map((c) => c.key);

		expect(keys).toContain('builtin.back');
	});

	it('an empty workspace → no close-everything or back candidates', () => {
		const keys = candidatesOf({ state: workspace([]), roots, canUndo: false, source: 'typed' }).map(
			(c) => c.key,
		);

		expect(keys).not.toContain('builtin.close_all');
		expect(keys).not.toContain('builtin.back');
	});
});

describe("suggestionsOf: actions that need the person's own words", () => {
	const tell = (args: Record<string, string> = {}) =>
		actionSpec({
			id: 'tell',
			label: 'Send a message',
			tool: 'send-message',
			args,
			params: { message: { type: 'text', verbatim: true } },
		});
	const keys = (root: ReturnType<typeof tell>) =>
		suggestionsOf({ state: workspace([]), roots: [root], canUndo: false }).map((s) => s.key);

	it('an unbound verbatim param → no chip (a click has no words), still a candidate to say', () => {
		const candidates = candidatesOf({
			state: workspace([]),
			roots: [tell()],
			canUndo: false,
			source: 'typed',
		});

		expect(keys(tell())).toEqual([]);
		expect(candidates.map((c) => c.key)).toContain('root.tell');
	});

	it('a pane action with an unbound verbatim param → no chip either', () => {
		const state = workspace([
			[pane('order', { result: paneResult({ actions: [tell(), actionSpec({ id: 'next' })] }) })],
		]);

		const chips = suggestionsOf({ state, roots: [], canUndo: false }).map((s) => s.key);

		expect(chips).toContain('order.next');
		expect(chips).not.toContain('order.tell');
	});

	it('a dictated one on a pane → a chip: the click opens its field; as a root it stays said', () => {
		const dictated = {
			...tell(),
			params: { message: { type: 'text' as const, verbatim: true, dictate: true } },
		};
		const state = workspace([[pane('order', { result: paneResult({ actions: [dictated] }) })]]);

		const chips = suggestionsOf({ state, roots: [], canUndo: false }).map((s) => s.key);

		expect(chips).toContain('order.tell');
		expect(keys(dictated)).toEqual([]);
	});

	it('the words already bound → a chip like any other', () => {
		expect(keys(tell({ message: 'Ship it' }))).toEqual(['root.tell']);
	});
});

describe('candidatesOf: a question about the screen', () => {
	const labelWith = (observed?: string[]) =>
		candidatesOf({
			state: workspace([[pane('a', { result: paneResult(observed ? { observed } : {}) })]]),
			roots: [],
			canUndo: false,
			source: 'transcript',
		}).find((c) => c.key === 'answer_from_screen')?.label;

	it('a pane that says what went on in it → what that can answer, never the lines themselves', () => {
		expect(labelWith(['It said: the cart is fixed'])).toContain('what it said');
		expect(labelWith(['It said: the cart is fixed'])).not.toContain('cart');
		expect(labelWith()).not.toContain('what it said');
	});
});
