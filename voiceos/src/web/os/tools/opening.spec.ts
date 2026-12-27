import { describe, expect, it } from 'bun:test';
import type { Screen } from '../nav.js';
import { openingOf } from './opening.js';

const session = (ref: string): Screen => ({ kind: 'session', ref });
const TASKS: Screen = { kind: 'list', list: 'tasks' };

describe('openingOf', () => {
	it('a fresh workspace made for its address → the address root', () =>
		expect(
			openingOf({
				start: session('a/main'),
				address: session('a/main'),
				inPlay: null,
				hasPane: false,
				builtFor: 'a/main',
			}),
		).toEqual({ kind: 'root', id: 'address' }));

	it('a kept workspace, the address naming what is in play → nothing to do', () =>
		expect(
			openingOf({
				start: session('a/main'),
				address: session('a/main'),
				inPlay: session('a/main'),
				hasPane: true,
				builtFor: 'a/main',
			}),
		).toBeNull());

	it('a kept workspace made for a/main, the address now b/main → b/main by its ref, never a/main', () =>
		expect(
			openingOf({
				start: session('b/main'),
				address: session('b/main'),
				inPlay: session('a/main'),
				hasPane: true,
				builtFor: 'a/main',
			}),
		).toEqual({ kind: 'action', actionId: 'open_session', ref: 'b/main' }));

	it('a task at the address → the task view by its ref', () =>
		expect(
			openingOf({
				start: session('b/main#2'),
				address: session('b/main#2'),
				inPlay: session('a/main'),
				hasPane: true,
				builtFor: 'a/main',
			}),
		).toEqual({ kind: 'action', actionId: 'open_task', ref: 'b/main#2' }));

	it('a list at the address → its root', () =>
		expect(
			openingOf({
				start: TASKS,
				address: TASKS,
				inPlay: session('a/main'),
				hasPane: true,
				builtFor: null,
			}),
		).toEqual({ kind: 'root', id: 'tasks' }));

	it('Settings at the address → its root', () =>
		expect(
			openingOf({
				start: { kind: 'settings' },
				address: { kind: 'settings' },
				inPlay: session('a/main'),
				hasPane: true,
				builtFor: null,
			}),
		).toEqual({ kind: 'root', id: 'settings' }));

	it('an empty kept workspace made for another address → Sessions: no pane to open the ref from', () =>
		expect(
			openingOf({
				start: session('b/main'),
				address: session('b/main'),
				inPlay: null,
				hasPane: false,
				builtFor: 'a/main',
			}),
		).toEqual({ kind: 'root', id: 'sessions' }));

	it('nothing at the address → a fresh workspace starts on Home, a kept one stays', () => {
		const start: Screen = { kind: 'home' };

		expect(
			openingOf({ start, address: null, inPlay: null, hasPane: false, builtFor: null }),
		).toEqual({ kind: 'root', id: 'home' });
		expect(
			openingOf({ start, address: null, inPlay: TASKS, hasPane: true, builtFor: null }),
		).toBeNull();
	});
});
