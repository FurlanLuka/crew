import { describe, expect, it } from 'bun:test';
import type { ActionSpec, MutationResult } from '../../../shared/os-protocol.js';
import type { ApiAsk } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { agent, MACHINES, permission, session, summary, task } from '../spec-fixtures.js';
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
import { runningAgents } from './agents-tools.js';
import { settingsActions } from './settings-tools.js';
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

describe('the lists', () => {
	it('all tasks → a row per open task opening its task view as a new group, a start for one not started', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await allTasks.load({ fields: {}, api });
		const actions = allTasks.actions({ data, fields: {} });

		expect(byId(actions, 'open:store-front/main#2')).toMatchObject({
			tool: TOOL.task,
			placement: 'new',
		});
		expect(ids(actions)).toContain('start:store-front/main#1');
		expect(allTasks.describe({ data, fields: {} }).speech).toBe('2 open tasks, 1 needs you.');
	});

	it('sessions → the workstreams and plain sessions, each opening its session', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await sessionsList.load({ fields: {}, api });

		expect(byId(sessionsList.actions({ data, fields: {} }), 'open:store-front/main')).toMatchObject(
			{ tool: TOOL.session },
		);
	});

	it('sessions → the groups said by name; one group, or all, shown in place', async () => {
		const { api } = fakeApi({
			...OVERVIEW_READS,
			sessions: {
				sessions: [
					...OVERVIEW_READS.sessions.sessions,
					summary('crew/main', { isActive: false, status: 'stopped' }),
				],
			},
			groups: {
				groups: [
					{
						id: 'g1',
						name: 'work',
						color: 'blue',
						members: ['store-front/main', 'chat/notes'],
						size: 2,
					},
				],
				active: ['store-front/main', 'chat/notes'],
			},
		});
		const data = await sessionsList.load({ fields: {}, api });
		const described = sessionsList.describe({ data, fields: {} });
		const actions = sessionsList.actions({ data, fields: {} });

		expect(described.speech).toBe('2 active sessions in 1 group: work.');
		expect(described.context).toMatchObject({ groups: ['work'], hiddenInactive: 1 });
		expect(byId(actions, 'group:g1')).toMatchObject({
			label: 'Show only the work group',
			tool: TOOL.sessions,
			args: { group: 'g1' },
			placement: 'replace',
		});
		expect(byId(actions, 'all')).toMatchObject({ args: { all: true }, placement: 'replace' });
		expect(ids(actions)).not.toContain('active');

		const one = await sessionsList.load({ fields: { group: 'work' }, api });

		expect(sessionsList.describe({ data: one, fields: { group: 'work' } })).toMatchObject({
			title: 'work',
			speech: '2 sessions in work.',
		});
		expect(ids(sessionsList.actions({ data: one, fields: { group: 'work' } }))).toContain('active');

		const all = await sessionsList.load({ fields: { all: true }, api });

		expect(all.groups.map((group) => group.head)).toEqual(['work', 'This Mac · inactive']);
	});

	it('sessions → a group asked for that is none says so', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await sessionsList.load({ fields: { group: 'holiday' }, api });

		expect(sessionsList.describe({ data, fields: { group: 'holiday' } }).speech).toBe(
			'No group is called holiday, so here are all of them. 2 active sessions.',
		);
	});

	it("needs you → a failing server opens its workstream's session, a task its own view", async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await needsYou.load({ fields: {}, api });
		const actions = needsYou.actions({ data, fields: {} });

		expect(byId(actions, 'open:server:store-front/main:api')).toMatchObject({
			tool: TOOL.session,
			args: { ref: 'store-front/main' },
			placement: 'new',
		});
		expect(byId(actions, 'open:task:store-front/main#2')).toMatchObject({ tool: TOOL.task });
	});

	it('needs you in play → a link to another session or task still opens through it', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await needsYou.load({ fields: {}, api });
		const actions = ids(needsYou.actions({ data, fields: {} }));

		expect(actions).toContain('open_session');
		expect(actions).toContain('open_task');
	});

	it("the running agents → a row opens that agent's steps in the same place, and back returns to all of them", async () => {
		const { api } = fakeApi({
			...OVERVIEW_READS,
			sessions: {
				sessions: [summary('store-front/main', { label: 'store-front', subagents: [agent('t1')] })],
			},
			runs: { subagents: [], peers: [] },
		});
		const data = await runningAgents.load({ fields: {}, api });

		expect(runningAgents.describe({ data, fields: {} }).speech).toBe('1 sub-agent running.');
		const open = byId(runningAgents.actions({ data, fields: {} }), 'open:store-front/main:t1');

		expect(open).toMatchObject({
			tool: TOOL.runs,
			args: { ref: 'store-front/main', id: 't1', from: 'agents' },
			placement: 'beside',
		});
		const fields = runsView.fields.parse(open.args);
		const runs = await runsView.load({ fields, api });
		const actions = runsView.actions({ data: runs, fields });

		expect(byId(actions, 'list')).toMatchObject({ tool: TOOL.agents });
		expect(byId(actions, 'session')).toMatchObject({ tool: TOOL.session, placement: 'new' });
	});

	it('every big card → offers the running agents, so the top bar button works on it', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const list = { data: await sessionsList.load({ fields: {}, api }), fields: {} };

		expect(ids(sessionsList.actions(list))).toContain(ROOT.agents);
		expect(ids(settingsActions())).toContain(ROOT.agents);
		expect(ids(sessionActions(toSessionPaneData(main, overview())))).toContain(ROOT.agents);
	});

	it('a name → every session holding it by name or ref and every open task by title, any case', () => {
		expect(findSessions(overview(), 'STORE').map((each) => each.ref)).toEqual(['store-front/main']);
		expect(findSessions(overview(), 'main').map((each) => each.ref)).toEqual(['store-front/main']);
		expect(findSessions(overview(), 'task 2').map((each) => each.ref)).toEqual([
			'store-front/main#2',
		]);
		expect(findSessions(overview(), 'notes').map((each) => each.ref)).toEqual(['chat/notes']);
		expect(findSessions(overview(), '  ')).toEqual([]);
	});

	it("a task number said → the tasks whose ref holds it, the workstream's name alone never", () => {
		expect(findSessions(overview(), 'main#1').map((each) => each.ref)).toEqual([
			'store-front/main#1',
		]);
	});
});
