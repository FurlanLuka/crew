import { describe, expect, it } from 'bun:test';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import { type Route, buildPath, matchRoute } from './router.js';

describe('matchRoute', () => {
	it.each<[string, string, Route]>([
		['/', '', { half: 'home' }],
		['/nowhere', '', { half: 'home' }],
		['/chat', '', { half: 'chat', screen: null }],
		['/chat/nowhere', '', { half: 'chat', screen: null }],
		['/chat/settings', '', { half: 'chat', screen: { kind: 'settings' } }],
		[
			'/chat/session/store-front/main%232',
			'',
			{ half: 'chat', screen: { kind: 'session', ref: 'store-front/main#2' } },
		],
		['/phone/k3f9a1c2', '', { half: 'chat', screen: null }],
		// Addresses from before Chat was one page.
		['/voice', '', { half: 'chat', screen: null }],
		['/voice/settings', '', { half: 'chat', screen: { kind: 'settings' } }],
		['/voice/activate/vm1', '', { half: 'chat', screen: { kind: 'list', list: 'sessions' } }],
		[
			'/voice/session/vm1:store-front/main',
			'',
			{ half: 'chat', screen: { kind: 'session', ref: 'vm1:store-front/main' } },
		],
		['/os/tasks', '', { half: 'chat', screen: { kind: 'list', list: 'tasks' } }],
		[
			'/setup',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'board', tab: 'workstreams' } },
		],
		[
			'/setup/repos',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'board', tab: 'repos' } },
		],
		[
			'/setup/workstreams',
			'?on=vm1',
			{ half: 'setup', machine: 'vm1', page: { page: 'board', tab: 'workstreams' } },
		],
		[
			'/setup/repo/signals/edit',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'repo-edit', name: 'signals' } },
		],
		[
			'/setup/workstream/store-front/main',
			'',
			{
				half: 'setup',
				machine: LOCAL_MACHINE,
				page: { page: 'workstream', ref: 'store-front/main' },
			},
		],
		[
			'/setup/workstream/store-front/main/duplicate',
			'',
			{
				half: 'setup',
				machine: LOCAL_MACHINE,
				page: { page: 'duplicate', ref: 'store-front/main' },
			},
		],
		[
			'/setup/workstreams/new/store-front',
			'',
			{
				half: 'setup',
				machine: LOCAL_MACHINE,
				page: { page: 'workstream-new', project: 'store-front' },
			},
		],
		[
			'/setup/projects',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'board', tab: 'repos' } },
		],
		[
			'/setup/workspaces',
			'?on=vm1',
			{ half: 'setup', machine: 'vm1', page: { page: 'board', tab: 'workstreams' } },
		],
		[
			'/setup/workspaces/new',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'workstream-new' } },
		],
		[
			'/setup/workspace/admin',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'board', tab: 'workstreams' } },
		],
		[
			'/setup/project/signals/edit',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'repo-edit', name: 'signals' } },
		],
		[
			'/setup/project/signals/check',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'check', name: 'signals' } },
		],
		[
			'/setup/worktree/store-front/main/logs',
			'',
			{
				half: 'setup',
				machine: LOCAL_MACHINE,
				page: { page: 'workstream', ref: 'store-front/main' },
			},
		],
		[
			'/setup/worktree/store-front/main/progress',
			'',
			{
				half: 'setup',
				machine: LOCAL_MACHINE,
				page: { page: 'workstream', ref: 'store-front/main' },
			},
		],
		[
			'/setup/worktree/store-front/main/rename',
			'',
			{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'rename', ref: 'store-front/main' } },
		],
		[
			'/setup/workspace/store-front/new-worktree',
			'',
			{
				half: 'setup',
				machine: LOCAL_MACHINE,
				page: { page: 'workstream-new', project: 'store-front' },
			},
		],
	])('%s%s → the route', (path, search, route) => expect(matchRoute(path, search)).toEqual(route));
});

describe('buildPath', () => {
	const routes: Route[] = [
		{ half: 'home' },
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'board', tab: 'repos' } },
		{ half: 'setup', machine: 'vm1', page: { page: 'repo', name: 'infra-ops' } },
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'board', tab: 'workstreams' } },
		{
			half: 'setup',
			machine: LOCAL_MACHINE,
			page: { page: 'workstream', ref: 'store-front/main' },
		},
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'workstream-new' } },
		{
			half: 'setup',
			machine: LOCAL_MACHINE,
			page: { page: 'workstream-new', project: 'store-front' },
		},
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'duplicate', ref: 'store-front/main' } },
		{
			half: 'setup',
			machine: LOCAL_MACHINE,
			page: { page: 'rename', ref: 'store-front/search' },
		},
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'import' } },
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'machine-new' } },
		{ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'check', name: 'signals' } },
		{ half: 'chat', screen: null },
		{ half: 'chat', screen: { kind: 'list', list: 'tasks' } },
		{ half: 'chat', screen: { kind: 'list', list: 'sessions' } },
		{ half: 'chat', screen: { kind: 'session', ref: 'vm1:store-front/main#2' } },
	];

	it.each(routes)('%j survives a reload: matchRoute(buildPath(route)) is the route', (route) => {
		const path = buildPath(route);
		const [pathname = '', search = ''] = path.split(/(?=\?)/);

		expect(matchRoute(pathname, search)).toEqual(route);
	});

	it("another machine's page carries it in the query; this Mac's does not", () => {
		expect(buildPath({ half: 'setup', machine: 'vm1', page: { page: 'settings' } })).toBe(
			'/setup/settings?on=vm1',
		);
		expect(buildPath({ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'settings' } })).toBe(
			'/setup/settings',
		);
	});
});
