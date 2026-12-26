import { describe, expect, it } from 'bun:test';
import type { Candidate } from './candidates.js';
import {
	acceptedArgs,
	type ChoiceAnswer,
	copyOwnWords,
	decide,
	pieceOf,
	planExecute,
	resetPageOnChange,
} from './decide.js';
import { type ActionParam, OPEN_BY_NAME } from '../../shared/os-protocol.js';
import { actionSpec, pane, paneResult, workspace } from './test-factories.js';

const CONF_MIN = 0.6;

const answer = (probabilities: Record<string, number>): ChoiceAnswer => {
	const [choice = '', confidence = 0] =
		Object.entries(probabilities).sort(([, a], [, b]) => b - a)[0] ?? [];

	return { choice, confidence, probabilities };
};

const act = (key: string, overrides: Parameters<typeof actionSpec>[0] = {}): Candidate => ({
	kind: 'action',
	key,
	label: `[Admins] ${overrides.label ?? key}`,
	action: actionSpec({ id: key, ...overrides }),
	paneId: 'p1',
	resultId: 'r1',
});

const meta = (key: 'answer_from_screen' | 'chit_chat' | 'unsupported'): Candidate => ({
	kind: 'meta',
	key,
	label: key,
	meta: key,
});

const run = (overrides: Partial<Parameters<typeof decide>[0]>) =>
	decide({
		action: answer({}),
		entity: undefined,
		enums: {},
		candidates: [],
		confMin: CONF_MIN,
		...overrides,
	});

describe('decide: action choice around confMin', () => {
	const next = act('next', { label: 'Next page', tool: 'users-table' });
	const open = act('open', { label: 'Open a user', tool: 'user-profile' });
	const filter = act('filter', { label: 'Change filters', tool: 'users-table' });

	it.each([
		['confidence above confMin', { next: 0.61, open: 0.39 }, 'next'],
		['confidence equal to confMin', { next: 0.6, open: 0.4 }, 'next'],
		['confidence below confMin, different tools', { next: 0.55, open: 0.45 }, 'ask'],
		['confidence below confMin, same tool', { next: 0.5, filter: 0.5 }, 'next'],
	] as const)('%s → %s', (_name, probabilities, expected) => {
		const result = run({ action: answer(probabilities), candidates: [next, open, filter] });

		expect(result.status === 'chosen' ? result.candidate.key : result.status).toBe(expected);
	});

	it('an ambiguous pair → asks naming both actions without the pane prefix', () => {
		const result = run({ action: answer({ next: 0.5, open: 0.5 }), candidates: [next, open] });

		expect(result).toMatchObject({
			status: 'ask',
			question: 'Did you mean: Next page, or Open a user?',
			reason: 'AMBIGUOUS_ACTION',
		});
	});

	it.each([
		['the action first', { next: 0.4, unsupported: 0.35 }],
		['"something else" first', { unsupported: 0.4, next: 0.35 }],
	])(
		'one action against "something else", %s → a yes-or-no question that offers the action',
		(_name, probabilities) => {
			const result = run({
				action: answer(probabilities),
				candidates: [next, meta('unsupported')],
			});

			expect(result).toMatchObject({
				status: 'ask',
				question: 'Did you mean: Next page?',
				options: ['Next page'],
				offer: { key: 'next' },
			});
		},
	);

	it('two meta options near-tied with unsupported → unsupported', () => {
		const result = run({
			action: answer({ chit_chat: 0.5, unsupported: 0.5 }),
			candidates: [meta('chit_chat'), meta('unsupported')],
		});

		expect(result.status === 'chosen' ? result.candidate.key : result.status).toBe('unsupported');
	});
});

describe('decide: parameters', () => {
	it('an entity param with a confident entity → bound to the entity id', () => {
		const open = act('open', { params: { id: { type: 'entity' } } });

		const result = run({
			action: answer({ open: 0.9 }),
			entity: answer({ u_003: 0.8, none: 0.2 }),
			candidates: [open],
		});

		expect(result).toMatchObject({ status: 'chosen', args: { id: 'u_003' } });
	});

	it.each([
		['no entity', answer({ none: 0.9 })],
		['a low-confidence entity', answer({ u_003: 0.5, u_004: 0.5 })],
	] as const)('%s → AMBIGUOUS_ENTITY', (_name, entity) => {
		const open = act('open', { params: { id: { type: 'entity' } } });

		expect(run({ action: answer({ open: 0.9 }), entity, candidates: [open] })).toMatchObject({
			status: 'ask',
			reason: 'AMBIGUOUS_ENTITY',
		});
	});

	it('enum answers: a value sets it, any clears a clearable field, not_mentioned keeps the bound value', () => {
		const filter = act('filter', {
			args: { role: 'admin', status: 'disabled', team: 'Sales' },
			params: {
				role: { type: 'enum', options: ['admin', 'editor'], clearable: true },
				status: { type: 'enum', options: ['active', 'disabled'], clearable: true },
				team: { type: 'enum', options: ['Sales', 'Growth'], clearable: true },
			},
		});

		const result = run({
			action: answer({ filter: 0.9 }),
			enums: {
				role: answer({ editor: 0.9 }),
				status: answer({ any: 0.9 }),
				team: answer({ not_mentioned: 0.9 }),
			},
			candidates: [filter],
		});

		expect(result).toMatchObject({
			status: 'chosen',
			args: { role: 'editor', status: null, team: 'Sales' },
		});
	});

	it('a required enum the request does not mention → MISSING_VALUE with the options', () => {
		const role = act('role', { params: { role: { type: 'enum', options: ['admin', 'viewer'] } } });

		expect(
			run({
				action: answer({ role: 0.9 }),
				enums: { role: answer({ not_mentioned: 0.9 }) },
				candidates: [role],
			}),
		).toEqual({
			status: 'ask',
			question: 'Which role: admin, viewer?',
			reason: 'MISSING_VALUE',
			options: ['admin', 'viewer'],
			candidate: expect.objectContaining({ kind: 'action' }),
		});
	});

	it('a verbatim text param → copied, not filled: nothing goes to Haiku and the enum beside it stays with Jev', () => {
		const tell = act('tell', {
			params: {
				message: { type: 'text', verbatim: true },
				to: { type: 'enum', options: ['billing', 'support'] },
			},
		});

		const result = run({
			action: answer({ tell: 0.9 }),
			enums: { to: answer({ support: 0.9 }) },
			candidates: [tell],
		});

		expect(result).toMatchObject({ status: 'chosen', copy: ['message'], args: { to: 'support' } });
		expect(result.status === 'chosen' ? Object.keys(result.fill) : null).toEqual([]);
	});

	it('a verbatim param something already set → left as it is, never copied over', () => {
		const tell = act('tell', {
			args: { message: 'Ship it' },
			params: {
				message: { type: 'text', verbatim: true },
				to: { type: 'enum', options: ['billing', 'support'] },
			},
		});

		const result = run({
			action: answer({ tell: 0.9 }),
			enums: { to: answer({ support: 0.9 }) },
			candidates: [tell],
		});

		expect(result).toMatchObject({ copy: [], args: { message: 'Ship it', to: 'support' } });
	});

	it('a verbatim param beside an ordinary text param → the ordinary one goes to Haiku, the verbatim one never', () => {
		const tell = act('tell', {
			params: { message: { type: 'text', verbatim: true }, subject: { type: 'text' } },
		});

		const result = run({ action: answer({ tell: 0.9 }), candidates: [tell] });

		expect(result).toMatchObject({ status: 'chosen', copy: ['message'] });
		expect(result.status === 'chosen' ? Object.keys(result.fill) : []).toEqual(['subject']);
	});

	it('an action with a text param → every unbound non-entity param goes to Haiku', () => {
		const form = act('fill', {
			params: {
				name: { type: 'text' },
				age: { type: 'number' },
				role: { type: 'enum', options: ['admin', 'viewer'] },
			},
		});

		const result = run({
			action: answer({ fill: 0.9 }),
			enums: { role: answer({ admin: 0.9 }) },
			candidates: [form],
		});

		expect(result.status === 'chosen' ? Object.keys(result.fill) : []).toEqual([
			'name',
			'age',
			'role',
		]);
	});
});

describe('resetPageOnChange', () => {
	it.each([
		['a filter changed', { role: 'admin', page: 3 }, { role: 'editor', page: 3 }, 1],
		['only the page changed', { role: 'admin', page: 3 }, { role: 'admin', page: 4 }, 4],
		[
			'a page that names something',
			{ page: 'tools' },
			{ page: 'tools', section: 'registering' },
			'tools',
		],
	] as const)('%s → page %s', (_name, before, after, page) => {
		expect(resetPageOnChange(before, after).page).toBe(page);
	});
});

describe('acceptedArgs', () => {
	const params: Record<string, ActionParam> = {
		role: { type: 'enum', options: ['admin', 'viewer'] },
		team: { type: 'enum', options: ['Sales'], clearable: true },
		page: { type: 'number', min: 1 },
		q: { type: 'text' },
	};

	it.each([
		['a declared enum value', { role: 'admin' }, { role: 'admin' }],
		['an enum value outside the options', { role: 'owner' }, {}],
		['null on a clearable enum', { team: null }, { team: null }],
		['null on a required enum', { role: null }, {}],
		['a number below the minimum', { page: 0 }, {}],
		['text as a number', { q: 3 }, {}],
		['an undeclared or inherited key', { status: 'disabled', constructor: 'x' }, {}],
	] as const)('%s → %j', (_name, args, expected) => {
		expect(acceptedArgs(params, args)).toEqual(expected);
	});
});

describe('decide: merged enum options', () => {
	it("an enum answer that isn't one of this action's options → ignored, the bound value stays", () => {
		const team = act('team', {
			args: { team: 'Sales' },
			params: { team: { type: 'enum', options: ['Sales', 'Growth'], clearable: true } },
		});

		const result = run({
			action: answer({ team: 0.9 }),
			enums: { team: answer({ Finance: 0.9 }) },
			candidates: [team],
		});

		expect(result).toMatchObject({ status: 'chosen', args: { team: 'Sales' } });
	});
});

describe('decide: required enum answered off-list', () => {
	it('a required enum whose answer belongs to another action → still asks, never runs without it', () => {
		const role = act('role', { params: { role: { type: 'enum', options: ['admin', 'viewer'] } } });

		expect(
			run({
				action: answer({ role: 0.9 }),
				enums: { role: answer({ owner: 0.9 }) },
				candidates: [role],
			}),
		).toMatchObject({ status: 'ask', reason: 'MISSING_VALUE' });
	});
});

describe('decide: "any" for a required enum', () => {
	it('"any role" where the action needs a role → asks which', () => {
		const role = act('role', { params: { role: { type: 'enum', options: ['admin', 'viewer'] } } });

		expect(
			run({
				action: answer({ role: 0.9 }),
				enums: { role: answer({ any: 0.9 }) },
				candidates: [role],
			}),
		).toMatchObject({ status: 'ask', reason: 'MISSING_VALUE' });
	});
});

describe('decide: candidates that do the same thing', () => {
	it('"go back" split between the back built-in and focusing that same group → merged, no question', () => {
		const back: Candidate = {
			kind: 'builtin',
			key: 'builtin.back',
			label: 'Go back',
			builtin: 'back',
			paneId: null,
			group: 'focus:g2',
		};
		const focus: Candidate = {
			kind: 'focus',
			key: 'focus.g2',
			label: 'Go back to the admins',
			groupId: 'g2',
			group: 'focus:g2',
		};

		const result = run({
			action: answer({ 'builtin.back': 0.5, 'focus.g2': 0.45 }),
			candidates: [back, focus],
		});

		expect(result).toMatchObject({ status: 'chosen', merged: true });
	});

	it.each([
		['going back likelier', { 'focus.g2': 0.42, 'root.find': 0.4 }],
		['the name likelier', { 'root.find': 0.42, 'focus.g2': 0.4 }],
	])('"open signals" split with a card in orbit, %s → opened by the name said', (_name, split) => {
		const focus: Candidate = {
			kind: 'focus',
			key: 'focus.g2',
			label: 'Go back to store-api',
			groupId: 'g2',
			group: 'focus:g2',
		};
		const find = act('root.find', { tool: 'find-session', group: OPEN_BY_NAME });

		const result = run({ action: answer(split), candidates: [focus, find] });

		expect(result).toMatchObject({ status: 'chosen', candidate: { key: 'root.find' } });
	});
});

describe('decide: go back vs close the same pane', () => {
	it('back and close of the same side pane near-tied → merged; back to two different groups → asks', () => {
		const back: Candidate = {
			kind: 'builtin',
			key: 'builtin.back',
			label: 'Go back',
			builtin: 'back',
			paneId: null,
			group: 'close:p3',
		};
		const close: Candidate = {
			kind: 'builtin',
			key: 'builtin.close',
			label: 'Close only this pane: Activity',
			builtin: 'close',
			paneId: 'p3',
			group: 'close:p3',
		};
		const g1: Candidate = {
			kind: 'focus',
			key: 'focus.g1',
			label: 'Go back to the admins',
			groupId: 'g1',
			group: 'focus:g1',
		};
		const g2: Candidate = {
			kind: 'focus',
			key: 'focus.g2',
			label: 'Go back to revenue',
			groupId: 'g2',
			group: 'focus:g2',
		};

		expect(
			run({
				action: answer({ 'builtin.back': 0.5, 'builtin.close': 0.45 }),
				candidates: [back, close],
			}),
		).toMatchObject({ status: 'chosen', merged: true });
		expect(
			run({ action: answer({ 'focus.g1': 0.5, 'focus.g2': 0.45 }), candidates: [g1, g2] }).status,
		).toBe('ask');
	});
});

describe('planExecute', () => {
	const disable = actionSpec({ id: 'disable', label: 'Disable', confirm: 'Disable {id}?' });
	const kofi = pane('p1', {
		resultId: 'r1',
		result: paneResult({
			entities: [{ id: 'u_3', label: 'Kofi Mensah' }],
			actions: [disable, actionSpec()],
		}),
	});
	const pending = {
		id: 'c1',
		paneId: 'p1',
		resultId: 'r1',
		action: actionSpec({ label: 'Send a reset' }),
		args: {},
		turnId: null,
	};
	const plan = (overrides: Partial<Parameters<typeof planExecute>[0]> = {}) =>
		planExecute({
			state: workspace([[kofi]]),
			action: disable,
			paneId: 'p1',
			resultId: 'r1',
			args: { id: 'u_3' },
			confirmed: false,
			source: 'typed',
			kind: 'mutation',
			...overrides,
		});

	it.each([
		['the pane reloaded since it was offered', { resultId: 'r-old' }],
		['the pane closed since', { paneId: 'p-gone' }],
		['a yes after the result changed', { resultId: 'r-old', confirmed: true }],
		[
			'the pane described itself again and no longer offers it',
			{ action: actionSpec({ id: 'archive', label: 'Archive' }) },
		],
		[
			'the pane now offers it for a different record',
			{ action: { ...disable, args: { id: 'u_9' } } },
		],
		[
			'a yes after the pane stopped offering it',
			{ action: actionSpec({ id: 'archive' }), confirmed: true },
		],
	] as const)('%s → stale, nothing runs', (_name, overrides) => {
		expect(plan(overrides)).toEqual({ kind: 'stale' });
	});

	it.each([
		[
			'a write the voice model asked for in its own words',
			'model_request',
			'mutation',
			'Send a reset?',
		],
		['a view the voice model asked for', 'model_request', 'view', null],
		['a write the person typed', 'typed', 'mutation', null],
		['a write the person said', 'transcript', 'mutation', null],
		['a write the person clicked', 'click', 'mutation', null],
	] as const)('%s, with no confirm of its own → asks %p', (_name, source, kind, question) => {
		const reset = actionSpec({ label: 'Send a reset (to their email)' });
		const planned = plan({ action: reset, source, kind });

		expect(planned.kind === 'ask' ? planned.ask : null).toBe(question);
	});

	it('a write the voice model asked for that has its own confirm → asks that, not the label', () => {
		expect(plan({ source: 'model_request' })).toMatchObject({ ask: 'Disable Kofi Mensah?' });
	});

	it('a write the voice model asked for, once confirmed → runs', () => {
		expect(plan({ action: actionSpec(), source: 'model_request', confirmed: true })).toEqual({
			kind: 'run',
			dropped: null,
		});
	});

	it('a confirm action not yet confirmed → asks, naming the entity as the screen labels it', () => {
		expect(plan()).toEqual({
			kind: 'ask',
			ask: 'Disable Kofi Mensah?',
			action: { ...disable, confirm: 'Disable Kofi Mensah?' },
		});
	});

	it.each([
		['a confirmed action', { confirmed: true }, null],
		['an action with no confirm', { action: actionSpec() }, null],
		['an action with no confirm while another waits', { action: actionSpec() }, pending],
		['a root action', { action: actionSpec(), paneId: null, resultId: null }, null],
	] as const)('%s → runs; the waiting one is dropped', (_name, overrides, waiting) => {
		const state = { ...workspace([[kofi]]), pending: waiting };

		expect(plan({ ...overrides, state })).toEqual({ kind: 'run', dropped: waiting });
	});

	it('a confirmed yes while its own confirmation is pending → runs, nothing reported as dropped', () => {
		expect(plan({ confirmed: true, state: { ...workspace([[kofi]]), pending } })).toEqual({
			kind: 'run',
			dropped: null,
		});
	});
});

describe('pieceOf', () => {
	const whole = ' So can you add a note on Sarah, say that, um, she should be promoted? ';

	it.each([
		['a part of the request → that part', 'she should be promoted', 'she should be promoted'],
		[
			"in other capitals → the person's own characters",
			'She Should Be Promoted',
			'she should be promoted',
		],
		[
			'with quotes or a full stop around it → without them',
			'"um, she should be promoted."',
			'um, she should be promoted',
		],
		['its own question mark → kept', 'she should be promoted?', 'she should be promoted?'],
		[
			'reworded, not in the request → the whole request',
			'Sarah deserves a promotion',
			whole.trim(),
		],
		['empty → the whole request', '', whole.trim()],
		['only punctuation → the whole request', '"."', whole.trim()],
		['not a string → the whole request', 42, whole.trim()],
		['missing → the whole request', undefined, whole.trim()],
	])('%s', (_name, piece, expected) => {
		expect(pieceOf(whole, piece)).toBe(expected);
	});
});

describe('copyOwnWords', () => {
	const params: Record<string, ActionParam> = {
		message: { type: 'text', verbatim: true },
		to: { type: 'enum', options: ['billing'] },
	};
	const from = (
		source: Parameters<typeof copyOwnWords>[0]['source'],
		text = '  call back monday ',
	) => copyOwnWords({ copy: ['message'], params, source, text });

	it.each([
		[
			'typed → the whole text, trimmed',
			'typed',
			{ status: 'copied', args: { message: 'call back monday' } },
		],
		[
			'spoken → the transcript',
			'transcript',
			{ status: 'copied', args: { message: 'call back monday' } },
		],
		["the voice model's wording → asked about, never copied", 'model_request', { status: 'ask' }],
		['a click said as its label → asked about', 'click', { status: 'ask' }],
	] as const)('%s', (_name, source, expected) => {
		expect(from(source)).toEqual(expected);
	});

	it('nothing but spaces → asked about: the action never runs with its words missing', () => {
		expect(from('typed', '   ')).toEqual({ status: 'ask' });
	});

	it("a name that is not one of the action's params → dropped", () => {
		expect(copyOwnWords({ copy: ['other'], params, source: 'typed', text: 'hi' })).toEqual({
			status: 'copied',
			args: {},
		});
	});
});

describe('decide: a name written from another param', () => {
	it('beside one read from the request → never read itself: it is written after its words', () => {
		const add = act('add', {
			params: {
				words: { type: 'text', verbatim: true, question: 'What should it do?' },
				title: { type: 'text', names: 'words' },
				named: { type: 'text', question: 'In which workstream?' },
			},
		});
		const decision = run({ action: answer({ add: 0.9 }), candidates: [add] });

		expect(decision.status === 'chosen' && Object.keys(decision.fill)).toEqual(['named']);
		expect(decision.status === 'chosen' && decision.copy).toEqual(['words']);
	});
});
