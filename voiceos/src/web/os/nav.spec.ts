import { describe, expect, it } from 'bun:test';
import { matchScreen, type Screen, screenPath } from './nav.js';

const TASKS: Screen = { kind: 'list', list: 'tasks' };
const session = (ref: string): Screen => ({ kind: 'session', ref });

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
