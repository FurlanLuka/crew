import { describe, expect, it } from 'bun:test';
import { matchScreen, type Screen, screenPath } from './nav.js';

const TASKS: Screen = { kind: 'list', list: 'tasks' };
const session = (ref: string): Screen => ({ kind: 'session', ref });

describe('the address', () => {
	it.each<[Screen | null, string]>([
		[null, '/chat'],
		[TASKS, '/chat/tasks'],
		[{ kind: 'list', list: 'sessions' }, '/chat/sessions'],
		[session('vm1:store-front/main#2'), '/chat/session/vm1%3Astore-front/main%232'],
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

	it('Home → the bare address, which names nothing: a kept workspace stays where it was', () => {
		expect(screenPath({ kind: 'home' })).toBe('/chat');
		expect(matchScreen([])).toBeNull();
	});

	it('the address a notification of several sessions opens → Home, by name', () =>
		expect(matchScreen(['home'])).toEqual({ kind: 'home' }));
});
