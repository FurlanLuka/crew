import { describe, expect, it } from 'bun:test';
import { CREW_SCREEN, type Screen, screenPath } from './os/nav.js';
import { matchRoute } from './router.js';

const WORKSTREAMS: Screen = { kind: 'page', page: 'workstreams' };
const REPOS: Screen = { kind: 'page', page: 'repos' };
const SETTINGS: Screen = { kind: 'settings' };

describe('matchRoute', () => {
	it.each<[string, Screen | null]>([
		['/', null],
		['/nowhere', null],
		['/chat', null],
		['/chat/nowhere', null],
		['/chat/settings', SETTINGS],
		['/chat/home', { kind: 'home' }],
		['/chat/workstreams', WORKSTREAMS],
		['/chat/repos', REPOS],
		['/chat/session/setup', CREW_SCREEN],
		['/chat/session/store-front/main%232', { kind: 'session', ref: 'store-front/main#2' }],
		['/phone/k3f9a1c2', null],
	])('%s → its screen', (path, screen) => expect(matchRoute(path)).toEqual(screen));

	it.each<[string, Screen | null]>([
		['/voice', null],
		['/voice/settings', SETTINGS],
		['/voice/activate/vm1', { kind: 'list', list: 'sessions' }],
		['/voice/session/vm1:store-front/main', { kind: 'session', ref: 'vm1:store-front/main' }],
		['/os/tasks', { kind: 'list', list: 'tasks' }],
	])('%s, from before Chat was one page → the same screen', (path, screen) =>
		expect(matchRoute(path)).toEqual(screen),
	);

	it.each<[string, Screen | null]>([
		['/setup', null],
		['/setup/workstreams', WORKSTREAMS],
		['/setup/workstreams/new/store-front', WORKSTREAMS],
		['/setup/workstream/store-front/main', WORKSTREAMS],
		['/setup/workspaces/new', WORKSTREAMS],
		['/setup/workspace/admin', WORKSTREAMS],
		['/setup/worktree/store-front/main/logs', WORKSTREAMS],
		['/setup/repos', REPOS],
		['/setup/repo/signals/edit', REPOS],
		['/setup/projects', REPOS],
		['/setup/project/signals/check', REPOS],
		['/setup/settings', SETTINGS],
		['/setup/machine/new', SETTINGS],
		['/setup/chat', CREW_SCREEN],
		['/setup/import', null],
		// A name every object has is no page.
		['/setup/constructor', null],
	])('%s, from Set up → where its things are now', (path, screen) =>
		expect(matchRoute(path)).toEqual(screen),
	);

	it.each<Screen | null>([
		null,
		CREW_SCREEN,
		WORKSTREAMS,
		REPOS,
		SETTINGS,
		{ kind: 'list', list: 'tasks' },
		{ kind: 'session', ref: 'vm1:store-front/main#2' },
	])('%j survives a reload', (screen) => expect(matchRoute(screenPath(screen))).toEqual(screen));
});
