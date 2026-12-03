import { describe, expect, it } from 'bun:test';
import {
	EMPTY_NAV,
	MAX_RECENT,
	type Nav,
	type Screen,
	canGoBack,
	forgetScreen,
	goBack,
	matchScreen,
	openScreen,
	screenPath,
	startAt,
	toggleSide,
} from './nav.js';

const session = (ref: string): Screen => ({ kind: 'session', ref });
const TASKS: Screen = { kind: 'list', list: 'tasks' };
const START = startAt(EMPTY_NAV, session('store-front/main'));

describe('openScreen', () => {
	it('the first screen is no step: nothing to go back to', () => {
		expect(START.screen).toEqual(session('store-front/main'));
		expect(canGoBack(START)).toBe(false);
		expect(startAt(START, TASKS)).toBe(START);
	});

	it('the screen it replaces → first of the miniatures; Back → where it was', () => {
		const opened = openScreen(START, session('store-api/main'));

		expect(opened.screen).toEqual(session('store-api/main'));
		expect(opened.recent).toEqual([session('store-front/main')]);
		expect(goBack(opened)).toEqual(START);
	});

	it('a screen already in the miniatures moves out of them, never twice', () => {
		const nav = [session('b/main'), session('c/main'), session('a/main')].reduce(
			(acc: Nav, screen) => openScreen(acc, screen),
			startAt(EMPTY_NAV, session('a/main')),
		);

		expect(nav.recent).toEqual([session('c/main'), session('b/main')]);
	});

	it(`at most ${MAX_RECENT} miniatures`, () => {
		const nav = Array.from({ length: 9 }, (_, index) => session(`p${index}/main`)).reduce(
			(acc: Nav, screen) => openScreen(acc, screen),
			START,
		);

		expect(nav.recent).toHaveLength(MAX_RECENT);
	});

	it('the same screen again → nothing changes, or only its side card', () => {
		expect(openScreen(START, session('store-front/main'))).toBe(START);
		expect(openScreen(START, session('store-front/main'), { kind: 'servers' }).side).toEqual({
			kind: 'servers',
		});
	});

	it("a workstream's card stays beside the next session; a list, Needs you and runs close it", () => {
		const withServers = toggleSide(START, { kind: 'servers' });

		expect(openScreen(withServers, session('store-api/main')).side).toEqual({ kind: 'servers' });
		expect(openScreen(withServers, TASKS).side).toBeNull();
		expect(openScreen(toggleSide(START, { kind: 'needs' }), session('b/main')).side).toBeNull();
		expect(
			openScreen(toggleSide(START, { kind: 'runs', id: null }), session('b/main')).side,
		).toBeNull();
	});
});

describe('toggleSide', () => {
	it('the same card closes it; logs are the servers card, and its back is the servers card', () => {
		const servers = toggleSide(START, { kind: 'servers' });

		expect(toggleSide(servers, { kind: 'servers' }).side).toBeNull();
		expect(toggleSide(servers, { kind: 'logs', server: 'web' }).side).toEqual({
			kind: 'logs',
			server: 'web',
		});
		expect(
			toggleSide(toggleSide(servers, { kind: 'logs', server: 'web' }), { kind: 'servers' }).side,
		).toEqual({
			kind: 'servers',
		});
		expect(canGoBack(servers)).toBe(false);
	});
});

describe('goBack', () => {
	it('nothing to go back to → the same nav', () => {
		expect(goBack(START)).toBe(START);
	});

	it('undoes one step at a time, side cards with their screen', () => {
		const one = toggleSide(openScreen(START, session('b/main')), { kind: 'tasks' });
		const two = openScreen(one, TASKS);

		expect(goBack(two).side).toEqual({ kind: 'tasks' });
		expect(goBack(goBack(two)).screen).toEqual(START.screen);
	});
});

describe('forgetScreen', () => {
	const isB = (screen: Screen) => screen.kind === 'session' && screen.ref === 'b/main';

	it('a session that is gone leaves the miniatures', () => {
		const nav = openScreen(openScreen(START, session('b/main')), session('c/main'));

		expect(forgetScreen(nav, isB).recent).toEqual([session('store-front/main')]);
		expect(forgetScreen(nav, () => false)).toBe(nav);
	});

	it('Back never lands on it: its steps go, and the others forget it too', () => {
		const nav = openScreen(openScreen(START, session('b/main')), session('c/main'));
		const forgotten = forgetScreen(nav, isB);

		expect(forgotten.history.map((step) => step.screen)).toEqual([session('store-front/main')]);
		expect(forgotten.history.flatMap((step) => step.recent)).toEqual([]);
		expect(goBack(forgotten).screen).toEqual(session('store-front/main'));
		expect(canGoBack(goBack(forgotten))).toBe(false);
	});

	it('steps left side by side the same, or the same as the screen shown, become one', () => {
		// a → b → a → b → c, then b is gone: a, a, (c) leaves one a; Back from c lands on it once.
		const nav = [
			session('b/main'),
			session('store-front/main'),
			session('b/main'),
			session('c/main'),
		].reduce((acc: Nav, screen) => openScreen(acc, screen), START);
		const forgotten = forgetScreen(nav, isB);

		expect(forgotten.history.map((step) => step.screen)).toEqual([session('store-front/main')]);

		// a → b → a, b gone: the step left is the screen already shown, so Back has nothing to undo.
		const onA = openScreen(openScreen(START, session('b/main')), session('store-front/main'));

		expect(canGoBack(forgetScreen(onA, isB))).toBe(false);
	});
});

describe('the address', () => {
	it.each<[Screen | null, string]>([
		[null, '/os'],
		[TASKS, '/os/tasks'],
		[{ kind: 'list', list: 'sessions' }, '/os/sessions'],
		[session('vm1:store-front/main#2'), '/os/session/vm1%3Astore-front/main%232'],
	])('%j ↔ %s', (screen, path) => {
		expect(screenPath(screen)).toBe(path);
		expect(
			matchScreen(
				path
					.split('/')
					.filter(Boolean)
					.slice(1)
					.map((part) => decodeURIComponent(part)),
			),
		).toEqual(screen);
	});
});
