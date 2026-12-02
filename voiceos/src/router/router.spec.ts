import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import type { Input, WorktreeInfo } from '../shared/protocol.js';
import { Store } from '../state/store.js';
import { routeTyped } from './router.js';

configureLog({ quiet: true });

const TASK = 'store-front/main#3';

const createWorktree = (ref: string): WorktreeInfo => ({
	ref,
	label: ref,
	branch: '',
	cwd: '/w',
	dirs: [],
	isPinned: false,
});

const createHarness = () => {
	const store = new Store();
	const inputs: Input[] = [];

	store.dispatch({
		type: 'worktrees',
		worktrees: [
			{
				...createWorktree('store-front/main'),
				tasks: [
					{
						n: 3,
						id: 'a1b2c3',
						title: 'Fix it',
						status: 'not_started',
						budget: { spent: 0 },
						rounds: { count: 1 },
						created: '2026-10-02T09:30:00Z',
						updated: '2026-10-02T09:30:00Z',
					},
				],
			},
			createWorktree('checkout-api/main'),
		],
	});
	store.dispatch({ type: 'active_loaded', refs: ['store-front/main', 'checkout-api/main'] });
	store.subscribe((stamped) => inputs.push(stamped.input));

	const view = (ref: string | null): void => {
		store.dispatch({
			type: 'switch_view',
			view: ref ? { kind: 'session', ref } : { kind: 'active' },
		});
		inputs.length = 0;
	};

	return { store, inputs, view };
};

describe('routeTyped', () => {
	it("typed into a session's own box → sent to that session as typed", () => {
		const harness = createHarness();

		harness.view('store-front/main');
		routeTyped(harness.store, '  run the tests ');

		expect(harness.inputs).toEqual([
			{ type: 'send', ref: 'store-front/main', text: 'run the tests' },
		]);
	});

	it('typed "by the way" into a working session\'s box → asked aside', () => {
		const harness = createHarness();

		harness.store.dispatch({ type: 'session_started', ref: 'store-front/main' });
		harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'refactor it' });
		harness.view('store-front/main');
		routeTyped(harness.store, 'btw which file was that?');

		expect(harness.inputs).toEqual([
			{ type: 'send', ref: 'store-front/main', text: 'btw which file was that?', aside: true },
		]);
	});

	it("typed into an inactive session's box → queued for it and activated; its start sends them", () => {
		const harness = createHarness();

		harness.view('store-front/main');
		harness.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		harness.inputs.length = 0;
		routeTyped(harness.store, 'run the tests');

		expect(harness.inputs).toEqual([
			{ type: 'send', ref: 'store-front/main', text: 'run the tests' },
			{ type: 'activate', ref: 'store-front/main' },
		]);
		expect(harness.store.state.active).toContain('store-front/main');
		expect(harness.store.state.sessions['store-front/main']?.status).toBe('starting');
		expect(harness.store.state.sessions['store-front/main']?.queue.map((m) => m.text)).toEqual([
			'run the tests',
		]);
	});

	it("typed into a task's box → sent to it, never activated: a task runs when written to", () => {
		const harness = createHarness();

		harness.view(TASK);
		routeTyped(harness.store, 'and the tests');

		expect(harness.inputs).toEqual([{ type: 'send', ref: TASK, text: 'and the tests' }]);
	});

	it('no session on screen, or blank words → nothing dispatched', () => {
		const harness = createHarness();

		harness.view(null);
		routeTyped(harness.store, 'run the tests');
		harness.view('store-front/main');
		routeTyped(harness.store, '   ');

		expect(harness.inputs).toEqual([]);
	});
});
