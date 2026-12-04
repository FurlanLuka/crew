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
import { devServers, describeServers, runsView, serversActions, toolsView } from './side-tools.js';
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

describe('the dev servers view', () => {
	const data = {
		label: 'store-front',
		servers: { workstream: 'store-front/main', isStarting: false, servers: WORKSTREAM.servers },
	};

	it('a failing server → said, logs and Fix for it, stop behind a yes; start once they are stopped', () => {
		expect(describeServers(data).speech).toBe('api is failing.');
		const actions = serversActions(data, 'store-front/main');

		expect(ids(actions)).toEqual(['restart', 'stop', 'logs:web', 'logs:api', 'fix:api']);
		expect(byId(actions, 'stop').confirm).toBe("Stop store-front's dev servers?");
		expect(
			ids(
				serversActions({ ...data, servers: { ...data.servers, servers: [] } }, 'store-front/main'),
			),
		).toEqual(['start']);
	});

	it('the loader → the servers and the workstream by its label', async () => {
		const { api } = fakeApi({ sessions: OVERVIEW_READS.sessions, servers: data.servers });

		expect(await devServers.load({ fields: { workstream: 'store-front/main' }, api })).toEqual(
			data,
		);
	});

	it('a run open → back to the list; another session’s exchange → no list to go back to', () => {
		const ctx = { data: { runs: [] }, self: runsView };

		expect(ids(runsView.actions({ ...ctx, fields: { ref: 'a/main', id: 't1' } }))).toEqual([
			'list',
		]);
		expect(
			ids(runsView.actions({ ...ctx, fields: { ref: 'a/main', id: 't1', other: true } })),
		).toEqual([]);
	});
});

describe('the tools view', () => {
	it('a saved tool’s Run asks for a yes first: it starts a task', () => {
		const [run] = toolsView.actions({
			data: { tools: [{ id: 'seed', name: 'Seed demo data', prompt: 'Seed it.' }] },
			fields: { workstream: 'store-front/main' },
			self: toolsView,
		} as never);

		expect(run && run.confirm).toBe('Run Seed demo data? It starts as its own task.');
	});
});
