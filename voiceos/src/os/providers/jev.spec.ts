import { describe, expect, it } from 'bun:test';
import type { Candidate } from '../rules/candidates.js';
import { ANY, NO_ENTITY, NOT_MENTIONED } from '../rules/decide.js';
import type { ActionSpec } from '../../shared/os-protocol.js';
import type { WorkspaceState } from '../rules/state.js';
import { jevRequestOf } from './jev.js';
import { action, paneResult } from '../test-support.js';

const roleFilter = action({
	id: 'role',
	label: 'Filter by role',
	params: { role: { type: 'enum', options: ['admin', 'editor'] } },
});
const roleAndStatus = action({
	id: 'both',
	label: 'Filter by role and status',
	params: {
		role: { type: 'enum', options: ['editor', 'viewer'] },
		status: { type: 'enum', options: ['active', 'disabled'] },
	},
});
const search = action({ id: 'search', label: 'Search', params: { query: { type: 'text' } } });

const actionCandidate = (spec: ActionSpec): Candidate => ({
	kind: 'action',
	key: `root.${spec.id}`,
	label: spec.label,
	action: spec,
	paneId: null,
	resultId: null,
});

const paneWith = (id: string, entities: { id: string; label: string }[]) => ({
	id,
	tool: 'users-table',
	args: {},
	resultId: `r-${id}`,
	result: paneResult({ entities }),
	stale: false,
});

const state: WorkspaceState = {
	groups: [
		{
			id: 'g1',
			key: 'centre',
			panes: [paneWith('p1', [{ id: 'u_3', label: 'Kofi Mensah (row 1)' }])],
		},
		{ id: 'g2', key: 'orbit', panes: [paneWith('p2', [{ id: 'u_9', label: 'Ana Silva' }])] },
	],
	active: 'p1',
	pending: null,
};

const request = (candidates: Candidate[], history: string[] = [], asked: string | null = null) =>
	jevRequestOf({
		text: 'show me the editors',
		history,
		screen: { centre: [] },
		state,
		candidates,
		asked,
	});

describe('jevRequestOf', () => {
	it.each<[string, Candidate[], string[]]>([
		[
			'no actions with enums → only the action and entity questions',
			[actionCandidate(search)],
			['action', 'entity'],
		],
		[
			'one enum param → a question for it',
			[actionCandidate(roleFilter)],
			['action', 'entity', 'role'],
		],
		[
			'enums across candidates → one question per name',
			[actionCandidate(roleFilter), actionCandidate(roleAndStatus)],
			['action', 'entity', 'role', 'status'],
		],
	])('%s', (_name, candidates, questions) => {
		expect(Object.keys(request(candidates).questions)).toEqual(questions);
	});

	it('the same enum on two candidates → their options pooled once, with any and not mentioned always offered', () => {
		const role = request([actionCandidate(roleFilter), actionCandidate(roleAndStatus)]).questions
			.role;

		expect(role?.criteria).toEqual({
			admin: null,
			editor: null,
			viewer: null,
			[ANY]: 'All / any role, or clear the role filter',
			[NOT_MENTIONED]: "The request doesn't mention a role",
		});
	});

	it('entities → only the centre panes, plus "no specific record"', () => {
		expect(request([actionCandidate(search)]).questions.entity?.criteria).toEqual({
			u_3: 'Kofi Mensah (row 1)',
			[NO_ENTITY]: 'No specific record',
		});
	});

	it('the action question → every candidate by key with its label', () => {
		const candidates = [
			actionCandidate(search),
			{ kind: 'meta', key: 'chit_chat', label: 'Small talk', meta: 'chit_chat' } as Candidate,
		];

		expect(request(candidates).questions.action?.criteria).toEqual({
			'root.search': 'Search',
			chit_chat: 'Small talk',
		});
	});

	it.each<[string, string[], string]>([
		['no earlier requests → "(none)"', [], 'Earlier requests:\n(none)\n\n'],
		[
			'earlier requests → one line each, oldest first',
			['show me the admins', 'open Kofi'],
			'Earlier requests:\n- show me the admins\n- open Kofi\n\n',
		],
	])('%s', (_name, history, start) => {
		expect(request([], history).state.startsWith(start)).toBe(true);
	});

	it('the state string Jev reads → exactly this', () => {
		expect(request([actionCandidate(search)], ['show me the admins']).state).toBe(
			'Earlier requests:\n- show me the admins\n\nScreen now: {"centre":[]}\n\nLatest request (decide for this one): show me the editors',
		);
	});

	it('after a question → Jev reads what was asked, just before the latest request', () => {
		expect(request([], [], 'Did you mean: Next page?').state).toBe(
			'Earlier requests:\n(none)\n\nScreen now: {"centre":[]}\n\nThe workspace just asked: Did you mean: Next page? (the latest request may be the answer)\n\nLatest request (decide for this one): show me the editors',
		);
	});
});
