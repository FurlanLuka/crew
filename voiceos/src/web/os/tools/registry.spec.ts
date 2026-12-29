import { describe, expect, it } from 'bun:test';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import { permission } from '../spec-fixtures.js';
import { TOOL } from '../../../shared/os-tools.js';
import { toHomeData } from '../home.js';
import { homeActions } from './home-tools.js';
import { ROOT, rootOfScreen, rootsFor, TOOLS } from './registry.js';
import { screenOfPane } from './screens.js';
import { OPEN_BY_REF, sessionActions, toSessionPaneData } from './session-tools.js';
import { serversActions } from './side-tools.js';
import { fakeApi, main, OVERVIEW_READS, overview, WORKSTREAM } from './tool-fixtures.js';

describe('the registry', () => {
	it('every tool name is unique, and the session and task views carry the names news opens', () => {
		const names = TOOLS.map((tool) => tool.name);

		expect(new Set(names).size).toBe(names.length);
		expect(names).toContain(TOOL.session);
		expect(names).toContain(TOOL.task);
	});

	it('the roots → home, needs, sessions, tasks, a search by name, a task added or closed by workstream name, a session started or managed by name, Setup and its pages, the settings; an address of a session adds one', () => {
		expect(rootsFor(null).map((root) => root.id)).toEqual([
			ROOT.home,
			ROOT.needs,
			ROOT.sessions,
			ROOT.tasks,
			ROOT.find,
			ROOT.newTask,
			ROOT.closeTasks,
			'start_session',
			'activate_named',
			'deactivate_named',
			'rename_named',
			ROOT.crew,
			ROOT.askCrew,
			ROOT.workstreams,
			ROOT.repos,
			ROOT.settings,
			ROOT.voiceKeys,
			ROOT.section,
		]);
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
		expect(rootOfScreen({ kind: 'home' })).toBe(ROOT.home);
		expect(rootOfScreen({ kind: 'settings' })).toBe(ROOT.settings);
		expect(rootOfScreen({ kind: 'page', page: 'repos' })).toBe(ROOT.repos);
	});

	it('every action of every pane below targets a tool in the registry', () => {
		const names = new Set(TOOLS.map((tool) => tool.name));
		const data = toSessionPaneData(
			{ ...main, asks: [permission], queue: [{ id: 'q1', text: 'go', at: 1 }], status: 'running' },
			overview(),
		);

		for (const each of [
			...sessionActions(data),
			...homeActions(toHomeData(overview())),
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

describe('the sidebar', () => {
	const REF = 'store-front/main';

	// Every tool that can be the big card. Some open beside another and stay when it is gone, or take the
	// place of one asked for from anywhere.
	it.each([
		[TOOL.home, {}],
		[TOOL.session, { ref: REF }],
		[TOOL.task, { ref: `${REF}#1` }],
		[TOOL.allTasks, {}],
		[TOOL.sessions, {}],
		[TOOL.needsYou, {}],
		[TOOL.findSession, { name: 'store' }],
		[TOOL.settings, {}],
		[TOOL.workstreams, {}],
		[TOOL.repos, {}],
		[TOOL.closeTasks, { task: '1' }],
		[TOOL.workstreamTasks, { workstream: REF }],
	])(
		'%s as the big card → a row opens from it, whatever happened to it since',
		async (name, args) => {
			const tool = TOOLS.find((each) => each.name === name);

			if (tool?.kind !== 'view') {
				throw new Error(`no view ${name}`);
			}

			const { api } = fakeApi({ ...OVERVIEW_READS, session: main });
			const fields = tool.fields.parse(args);
			const ctx = { fields, api };
			const data = await (tool.load as (ctx: unknown) => Promise<unknown>)(ctx);
			const actions = (tool.actions as (ctx: unknown) => ActionSpec[])({ ...ctx, data });
			const openers = actions.filter((each) =>
				Object.values<string>(OPEN_BY_REF).includes(each.id),
			);

			expect(openers.map((each) => each.isFromAnywhere)).toEqual([true, true]);
		},
	);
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
		expect(screenOfPane({ tool: TOOL.home, args: {} })).toEqual({ kind: 'home' });
		expect(screenOfPane({ tool: TOOL.needsYou, args: {} })).toBeNull();
	});
});
