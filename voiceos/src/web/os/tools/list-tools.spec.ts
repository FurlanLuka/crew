import { describe, expect, it } from 'bun:test';
import type { ActionSpec, MutationResult } from '@furlanluka/gen-ui-workspace/protocol';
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
import { TOOL } from '../../../shared/genui-tools.js';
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

	it('a name → every session or open task holding it, any case, ref included', () => {
		expect(findSessions(overview(), 'STORE').map((each) => each.ref)).toEqual([
			'store-front/main',
			'store-front/main#1',
			'store-front/main#2',
		]);
		expect(findSessions(overview(), 'notes').map((each) => each.ref)).toEqual(['chat/notes']);
		expect(findSessions(overview(), '  ')).toEqual([]);
	});
});
