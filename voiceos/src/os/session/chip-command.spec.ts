import { describe, expect, it } from 'bun:test';
import type { WorkspaceState } from '../rules/state.js';
import { type ChipPlan, chipCommandOf } from './chip-command.js';
import { action, paneResult } from '../test-support.js';

const disable = action({
	id: 'disable',
	label: 'Disable Kofi',
	tool: 'update-user',
	args: { id: 'u_3' },
});
const search = action({
	id: 'search',
	label: 'Search users',
	tool: 'users-table',
	params: { query: { type: 'text' } },
});
const dictate = action({
	id: 'dictate',
	label: 'Write a message',
	tool: 'users-table',
	params: { text: { type: 'text', verbatim: true, dictate: true } },
});
const admins = action({ id: 'admins', label: 'Show me the admins', tool: 'users-table' });
const state: WorkspaceState = {
	groups: [
		{
			id: 'g2',
			key: 'users-table',
			panes: [
				{
					id: 'p1',
					tool: 'users-table',
					args: {},
					resultId: 'r1',
					result: paneResult({ actions: [disable, search, dictate] }),
					stale: false,
				},
			],
		},
	],
	active: 'p1',
	pending: null,
};
const roots = [admins, { ...search, id: 'find' }];

describe('chipCommandOf', () => {
	it.each<[string, string, string | null, ChipPlan]>([
		[
			'a pane action → the click it is, on the result the chip was made for',
			'p1.disable',
			'r1',
			{
				kind: 'command',
				command: { type: 'click', paneId: 'p1', resultId: 'r1', actionId: 'disable', turnId: 't9' },
			},
		],
		[
			'a pane action on an older result → still the click: the session refuses it as stale',
			'p1.disable',
			'r0',
			{
				kind: 'command',
				command: { type: 'click', paneId: 'p1', resultId: 'r0', actionId: 'disable', turnId: 't9' },
			},
		],
		['a pane action whose pane closed → stale', 'p7.disable', 'r1', { kind: 'stale' }],
		['an action the pane no longer has → stale', 'p1.delete', 'r1', { kind: 'stale' }],
		['a pane action that needs spoken values → said instead', 'p1.search', 'r1', { kind: 'say' }],
		[
			'a dictated pane action → the click: it opens the field, the words come after',
			'p1.dictate',
			'r1',
			{
				kind: 'command',
				command: { type: 'click', paneId: 'p1', resultId: 'r1', actionId: 'dictate', turnId: 't9' },
			},
		],
		[
			'a root → executed with its own args',
			'root.admins',
			null,
			{
				kind: 'command',
				command: {
					type: 'execute',
					action: admins,
					paneId: null,
					resultId: null,
					args: {},
					turnId: 't9',
					source: 'click',
				},
			},
		],
		['a root that needs spoken values → said instead', 'root.find', null, { kind: 'say' }],
		['a root that is gone → stale', 'root.reports', null, { kind: 'stale' }],
		[
			'yes → confirms the confirmation the chip was made for',
			'confirm_yes',
			'c4',
			{
				kind: 'command',
				command: { type: 'confirm', answer: 'yes', pendingId: 'c4', turnId: 't9', source: 'click' },
			},
		],
		[
			'cancel → declines it',
			'confirm_no',
			'c4',
			{
				kind: 'command',
				command: { type: 'confirm', answer: 'no', pendingId: 'c4', turnId: 't9', source: 'click' },
			},
		],
		['yes without a stamp → stale', 'confirm_yes', null, { kind: 'stale' }],
		[
			'close → the pane the chip named',
			'builtin.close',
			'p1',
			{ kind: 'command', command: { type: 'close', paneId: 'p1', turnId: 't9' } },
		],
		[
			'go back to an orbit group → focuses it',
			'focus.g5',
			null,
			{ kind: 'command', command: { type: 'focus', groupId: 'g5', turnId: 't9' } },
		],
		[
			'close everything',
			'builtin.close_all',
			null,
			{ kind: 'command', command: { type: 'close_all', turnId: 't9' } },
		],
		['undo', 'builtin.undo', null, { kind: 'command', command: { type: 'undo', turnId: 't9' } }],
		['a key nobody makes → stale', 'meta.chit_chat', null, { kind: 'stale' }],
	])('%s', (_name, key, stamp, plan) => {
		expect(chipCommandOf({ key, stamp, state, roots, turnId: 't9' })).toEqual(plan);
	});
});
