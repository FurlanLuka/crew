import type { ActionSpec, PaneResult } from '../../shared/os-protocol.js';
import type { Pane, WorkspaceState } from './state.js';

export const actionSpec = (overrides: Partial<ActionSpec> = {}): ActionSpec => ({
	id: 'next',
	label: 'Next page',
	tool: 'users-table',
	placement: 'replace',
	args: {},
	params: {},
	...overrides,
});

export const paneResult = (overrides: Partial<PaneResult> = {}): PaneResult => ({
	title: 'Admins',
	spokenTitle: 'the admins',
	subtitle: '12 people',
	summary: '12 people',
	speech: '12 admins.',
	size: 'wide',
	context: {},
	entities: [],
	actions: [],
	...overrides,
});

export const pane = (id: string, overrides: Partial<Pane> = {}): Pane => ({
	id,
	tool: 'users-table',
	args: {},
	resultId: `r-${id}`,
	result: paneResult(),
	stale: false,
	...overrides,
});

/** A workspace whose centre is the first group; each group is a list of panes. */
export const workspace = (groups: Pane[][], active: string | null = null): WorkspaceState => ({
	groups: groups.map((panes, i) => ({ id: `g${i}`, key: `key-${i}`, panes })),
	active: active ?? groups[0]?.at(-1)?.id ?? null,
	pending: null,
});
