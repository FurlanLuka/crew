import { describe, expect, it } from 'bun:test';
import type { ActionSpec, MutationResult } from '../../../shared/os-protocol.js';
import type { ApiAsk } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { MACHINES, permission, session, summary, task } from '../spec-fixtures.js';
import { toOsCall } from './dispatch.js';
import { allTasks, findSessions, needsYou, sessionsList } from './list-tools.js';
import {
	answerAsk,
	decideQueued,
	type MUTATIONS,
	sendWords,
	serversLifecycle,
	taskVerb,
} from './mutations.js';
import { TOOL } from '../../../shared/os-tools.js';
import { ROOT, rootOfScreen, rootsFor, TOOLS } from './registry.js';
import { screenOfPane } from './screens.js';
import {
	describeSession,
	sessionActions,
	sessionView,
	taskView,
	toSessionPaneData,
	viewOf,
} from './session-tools.js';
import { devServers, describeServers, runsView, serversActions } from './side-tools.js';
import {
	byId,
	click,
	fakeApi,
	ids,
	main,
	OVERVIEW_READS,
	overview,
	WORKSTREAM,
} from './tool-fixtures.js';

describe('the registry', () => {
	it('every tool name is unique, and the session and task views carry the names news opens', () => {
		const names = TOOLS.map((tool) => tool.name);

		expect(new Set(names).size).toBe(names.length);
		expect(names).toContain(TOOL.session);
		expect(names).toContain(TOOL.task);
	});

	it('the roots → needs, the running agents, sessions, a group by name, tasks, a search by name, a task added or closed by workstream name, a session started or managed by name, the settings; an address of a session adds one', () => {
		expect(rootsFor(null).map((root) => root.id)).toEqual([
			ROOT.needs,
			ROOT.agents,
			ROOT.sessions,
			ROOT.group,
			ROOT.tasks,
			ROOT.find,
			ROOT.newTask,
			ROOT.closeTasks,
			'start_session',
			'activate_named',
			'deactivate_named',
			'rename_named',
			'group_named',
			ROOT.settings,
			ROOT.voiceKeys,
			ROOT.section,
		]);
		expect(rootsFor(null).find((root) => root.id === ROOT.group)).toMatchObject({
			tool: TOOL.sessions,
			params: { group: { type: 'text' } },
		});
		const withAddress = rootsFor({ kind: 'session', ref: 'store-front/main#2' });
		const address = withAddress.find((root) => root.id === ROOT.address);

		expect(address).toMatchObject({
			tool: TOOL.task,
			args: { ref: 'store-front/main#2' },
		});
		// crew's server runs only a root it offers as a chip.
		expect(address).not.toHaveProperty('suggest');
		expect(rootOfScreen({ kind: 'list', list: 'tasks' })).toBe(ROOT.tasks);
		expect(rootOfScreen({ kind: 'session', ref: 'x/main' })).toBe(ROOT.address);
		expect(rootOfScreen({ kind: 'settings' })).toBe(ROOT.settings);
	});

	it('every action of every pane below targets a tool in the registry', () => {
		const names = new Set(TOOLS.map((tool) => tool.name));
		const data = toSessionPaneData(
			{ ...main, asks: [permission], queue: [{ id: 'q1', text: 'go', at: 1 }], status: 'running' },
			overview(),
		);

		for (const each of [
			...sessionActions(data),
			...serversActions(
				{
					label: 'store-front',
					servers: {
						workstream: 'store-front/main',
						isStarting: false,
						servers: WORKSTREAM.servers,
					},
				},
				'store-front/main',
			),
		]) {
			if (each) {
				expect(names.has(each.tool)).toBe(true);
			}
		}
	});
});

describe('screenOfPane', () => {
	it('a session, a task, the lists → their address; Needs you → none', () => {
		expect(screenOfPane({ tool: TOOL.task, args: { ref: 'a/main#1' } })).toEqual({
			kind: 'session',
			ref: 'a/main#1',
		});
		expect(screenOfPane({ tool: TOOL.allTasks, args: {} })).toEqual({
			kind: 'list',
			list: 'tasks',
		});
		expect(screenOfPane({ tool: TOOL.needsYou, args: {} })).toBeNull();
	});
});
