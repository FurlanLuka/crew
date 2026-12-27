import { describe, expect, it } from 'bun:test';
import {
	devServers,
	describeServers,
	openPageActions,
	runsView,
	serverLogs,
	serversActions,
	toolsActions,
} from './side-tools.js';
import { byId, click, fakeApi, ids, OVERVIEW_READS, WORKSTREAM } from './tool-fixtures.js';

describe('the dev servers view', () => {
	const data = {
		label: 'store-front',
		servers: { workstream: 'store-front/main', isStarting: false, servers: WORKSTREAM.servers },
	};

	it('a failing server → said, logs and Fix for it, stop behind a yes; start once they are stopped', () => {
		expect(describeServers(data).speech).toBe('api is failing.');
		const actions = serversActions(data, 'store-front/main');

		expect(ids(actions)).toEqual([
			'restart',
			'stop',
			'logs:web',
			'logs:api',
			'fix:api',
			'open_page:web',
		]);
		expect(byId(actions, 'stop').confirm).toBe("Stop store-front's dev servers?");
		expect(
			ids(
				serversActions({ ...data, servers: { ...data.servers, servers: [] } }, 'store-front/main'),
			),
		).toEqual(['start']);
	});

	it('two servers with a page → each its own group, so a doubt between them is asked about', () => {
		const [web] = WORKSTREAM.servers;
		const actions = openPageActions('store-front/main', [web!, { ...web!, name: 'admin' }]);

		expect(actions.map((each) => (each ? each.group : null))).toEqual([
			'open_page:web',
			'open_page:admin',
		]);
		expect(byId(actions, 'open_page:web').args).toEqual({
			workstream: 'store-front/main',
			name: 'web',
			url: 'http://localhost:4200',
		});
	});

	it('servers still starting → said so, and no page to open yet', () => {
		const [web] = WORKSTREAM.servers;
		const starting = [{ ...web!, state: 'starting' as const }];

		expect(
			describeServers({ ...data, servers: { ...data.servers, servers: starting } }).speech,
		).toBe('web is still starting.');
		expect(ids(openPageActions('store-front/main', starting))).toEqual([]);
	});

	it('the loader → the servers and the workstream by its label', async () => {
		const { api } = fakeApi({ sessions: OVERVIEW_READS.sessions, servers: data.servers });

		expect(await devServers.load({ fields: { workstream: 'store-front/main' }, api })).toEqual(
			data,
		);
	});

	it('a log → opens without reading it: a slow one never holds the page up', async () => {
		const { api } = fakeApi({ sessions: OVERVIEW_READS.sessions, servers: data.servers });
		const fields = { workstream: 'store-front/main', server: 'web' };

		expect(await serverLogs.load({ fields, api })).toEqual(data);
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
	const actions = toolsActions(
		{
			label: 'store-front',
			tools: [{ id: 'seed', name: 'Seed demo data', prompt: 'Seed it.' }],
		},
		'store-front/main',
	);

	it('a run says where it goes and asks for a yes first; so does a delete', () => {
		expect(ids(actions)).toEqual(['run:seed', 'run_main:seed', 'remove:seed']);
		expect(actions.map((each) => (each ? each.confirm : undefined))).toEqual([
			'Run Seed demo data? It starts as its own task.',
			"Send Seed demo data to store-front's main session?",
			"Delete Seed demo data? It can't be undone.",
		]);
	});

	it('as a task, in the main session (queued when it cannot take it now), deleted → its requests', async () => {
		const path = '/tools/seed/run';
		const workstream = 'store-front/main';
		const asTask = await click(byId(actions, 'run:seed'));

		expect(asTask.acts).toEqual([{ method: 'POST', path, body: { workstream, where: 'task' } }]);

		const inMain = await click(byId(actions, 'run_main:seed'), {
			answer: { ok: true, isQueued: true },
		});

		expect(inMain.acts).toEqual([{ method: 'POST', path, body: { workstream, where: 'main' } }]);
		expect(inMain.result).toMatchObject({
			speech: 'Queued Seed demo data: it goes to store-front once it can take it.',
		});
		expect((await click(byId(actions, 'remove:seed'))).acts).toEqual([
			{ method: 'DELETE', path: '/tools/seed' },
		]);
	});
});
