import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import type { Input, State, WorktreeInfo } from '../shared/protocol.js';
import type { Effect } from '../state/reducer.js';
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
	const effects: Effect[] = [];

	store.onEffect((effect) => {
		effects.push(effect);
	});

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
		effects.length = 0;
	};

	return { store, inputs, effects, view };
};

// A store standing in for one whose state the reducer never reaches: what routeTyped reads and dispatches.
const createFakeStore = (state: State, inputs: Input[]): Store =>
	({ state, dispatch: (input: Input) => inputs.push(input) }) as unknown as Store;

const PERMISSION = {
	id: 'p1',
	ref: 'store-front/main',
	at: 1,
	kind: 'permission' as const,
	toolName: 'Bash',
	summary: 'run git push',
	input: { command: 'git push' },
	suggestions: [],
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

		harness.store.dispatch({ type: 'session_started', ref: 'store-front/main' });

		expect(harness.effects).toContainEqual(
			expect.objectContaining({
				type: 'worker_send',
				ref: 'store-front/main',
				text: 'run the tests',
			}),
		);
		expect(harness.store.state.sessions['store-front/main']?.queue).toEqual([]);
	});

	it("typed into a task's box → sent to it, never activated: a task runs when written to", () => {
		const harness = createHarness();

		harness.view(TASK);
		routeTyped(harness.store, 'and the tests');

		expect(harness.inputs).toEqual([{ type: 'send', ref: TASK, text: 'and the tests' }]);
		expect(harness.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: TASK }),
		);
		expect(harness.store.state.active).not.toContain(TASK);
	});

	it("typed into a task's box whose workstream is gone → dropped, never activated", () => {
		const harness = createHarness();

		harness.view(TASK);
		const { [`store-front/main`]: _gone, ...sessions } = harness.store.state.sessions;
		const inputs: Input[] = [];
		routeTyped(createFakeStore({ ...harness.store.state, sessions }, inputs), 'and the tests');

		expect(inputs).toEqual([]);
	});

	it('typed "yes" while a permission is open → nothing sent, the ask still waits for its buttons', () => {
		const harness = createHarness();

		harness.view('store-front/main');
		harness.store.dispatch({ type: 'ask_opened', ask: PERMISSION });
		harness.inputs.length = 0;
		harness.effects.length = 0;
		routeTyped(harness.store, 'yes');

		expect(harness.inputs).toEqual([]);
		expect(harness.effects).toEqual([]);
		expect(harness.store.state.asks.map((ask) => ask.id)).toEqual(['p1']);
	});

	it('typed while a question, plan or held /clear waits → nothing sent', () => {
		const ref = 'store-front/main';
		const waits: Pick<State, 'asks' | 'denials'>[] = [
			{
				asks: [{ id: 'q', ref, at: 1, kind: 'question', input: {}, questions: [] }],
				denials: [],
			},
			{ asks: [{ id: 'pl', ref, at: 1, kind: 'plan', input: {}, plan: 'Do it' }], denials: [] },
			{
				asks: [{ id: 'c', ref, at: 1, kind: 'command', command: 'clear', text: '/clear' }],
				denials: [],
			},
		];

		for (const wait of waits) {
			const harness = createHarness();
			const inputs: Input[] = [];

			harness.view(ref);
			routeTyped(createFakeStore({ ...harness.store.state, ...wait }, inputs), 'no, stop');

			expect(inputs).toEqual([]);
		}
	});

	it('a blocked call on its card → typed words still go: the card has its own Allow', () => {
		const ref = 'store-front/main';
		const harness = createHarness();
		const inputs: Input[] = [];

		harness.view(ref);
		routeTyped(
			createFakeStore(
				{
					...harness.store.state,
					denials: [{ id: 'd', ref, at: 1, toolName: 'Bash', summary: 'rm -rf' }],
				},
				inputs,
			),
			'use git clean instead',
		);

		expect(inputs).toEqual([{ type: 'send', ref, text: 'use git clean instead' }]);
	});

	it('"btw" while a plan waits on a blocked session → asked aside; the plan keeps waiting', () => {
		const ref = 'store-front/main';
		const harness = createHarness();

		harness.view(ref);
		harness.store.dispatch({ type: 'session_started', ref });
		harness.store.dispatch({ type: 'send', ref, text: 'plan the refactor' });
		harness.store.dispatch({
			type: 'ask_opened',
			ask: { id: 'pl', ref, at: 1, kind: 'plan', input: {}, plan: 'Do it' },
		});
		harness.inputs.length = 0;
		routeTyped(harness.store, 'btw why step 3?');

		expect(harness.inputs).toEqual([{ type: 'send', ref, text: 'btw why step 3?', aside: true }]);
		expect(harness.store.state.asks.map((ask) => ask.id)).toEqual(['pl']);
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
