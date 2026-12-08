import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { Store } from '../state/store.js';
import type { CheckRow, RouteRow } from './servers.js';
import { DevWatch, type DevCrew } from './watch.js';

configureLog({ quiet: true });

const REF = 'store-front/main';
const createRow = (server: string, patch: Partial<CheckRow> = {}): CheckRow => ({
	project: server,
	server,
	port: 3000,
	alive: true,
	listening: true,
	referenced: true,
	...patch,
});

const createHarness = ({
	rows = [createRow('api'), createRow('web')],
	routes = [{ worktree: REF, server_name: 'api', url: 'http://localhost:3000' }] as RouteRow[],
} = {}) => {
	// crew as the watcher sees it: canned rows, routes and a fix prompt, recording every call.
	const store = new Store();

	store.dispatch({
		type: 'worktrees',
		worktrees: [{ ref: REF, label: REF, branch: 'main', cwd: '/w', dirs: [], isPinned: false }],
	});
	store.dispatch({ type: 'active_loaded', refs: [REF] });
	store.dispatch({ type: 'session_started', ref: REF });

	const calls: string[] = [];
	// Only a crew command that failed is told, as a notice on the session.
	const notices: string[] = [];
	const offers: string[] = [];

	store.subscribe(({ input }) => {
		if (input.type === 'session_notice') {
			notices.push(input.text);
		}

		if (input.type === 'dev_offer') {
			offers.push(input.offer.ref);
		}
	});

	const crew = {
		rows,
		routes,
		devFails: false,
		fixPromptFails: false,
		runDev: async (ref: string, action: string) => {
			calls.push(`dev ${action} ${ref}`);

			if (crew.devFails) {
				throw new Error('port in use');
			}

			return '';
		},
		checkServers: async (ref: string, { wait = false } = {}) => {
			calls.push(`check ${ref}${wait ? ' --wait' : ''}`);

			return crew.rows;
		},
		readDevRoutes: async () => crew.routes,
		readFixPrompt: async (ref: string) => {
			calls.push(`fix ${ref}`);

			if (crew.fixPromptFails) {
				throw new Error('timed out');
			}

			return `fix prompt for ${ref}`;
		},
	};
	const clock = { now: 1000 };
	const watch = new DevWatch({
		store,
		crew: crew as unknown as DevCrew,
		now: () => clock.now,
	});

	const start = async () => {
		store.dispatch({ type: 'dev_start', ref: REF });
		await watch.handle({ type: 'dev', ref: REF, action: 'start' });
	};

	return { store, crew, watch, calls, notices, offers, start, clock };
};

describe('DevWatch start', () => {
	it('nothing running → crew starts, waits for the verdict; all up → no offer, nothing told', async () => {
		const harness = createHarness();
		await harness.start();
		expect(harness.calls).toEqual([`dev start ${REF}`, `check ${REF} --wait`]);
		expect(harness.notices).toEqual([]);
		expect(harness.offers).toEqual([]);
		expect(harness.store.state.devStarting).toEqual([]);
		expect(harness.store.state.devServers[REF]?.map((server) => server.state)).toEqual([
			'running',
			'running',
		]);
		expect(harness.store.state.devServers[REF]?.[0]?.url).toBe('http://localhost:3000');
	});

	it('a server dies during the start → a fix offer naming it', async () => {
		const harness = createHarness({ rows: [createRow('api', { alive: false }), createRow('web')] });
		await harness.start();
		expect(harness.store.state.devOffer).toEqual({ ref: REF, servers: ['api'], at: 1000 });
	});

	it('already running → crew not called', async () => {
		const harness = createHarness();
		harness.store.dispatch({
			type: 'dev_servers',
			ref: REF,
			servers: [{ name: 'api', port: 1, url: null, state: 'running', detail: null }],
			isSettled: false,
		});
		await harness.start();
		expect(harness.calls).toEqual([]);
		expect(harness.notices).toEqual([]);
		expect(harness.store.state.devStarting).toEqual([]);
	});

	it('already failing → the fix offer, crew not called', async () => {
		const harness = createHarness();
		harness.store.dispatch({
			type: 'dev_servers',
			ref: REF,
			servers: [{ name: 'api', port: 1, url: null, state: 'died', detail: null }],
			isSettled: false,
		});
		await harness.start();
		expect(harness.calls).toEqual([]);
		expect(harness.store.state.devOffer?.servers).toEqual(['api']);
	});

	it('crew cannot start them → a notice with what crew said, and no longer marked starting', async () => {
		const harness = createHarness();
		harness.crew.devFails = true;
		await harness.start();
		expect(harness.notices).toEqual([
			'The dev servers did not start. crew said: Error: port in use',
		]);
		expect(harness.store.state.sessions[REF]?.stream.at(-1)).toMatchObject({
			kind: 'notice',
			text: 'The dev servers did not start. crew said: Error: port in use',
		});
		expect(harness.store.state.devStarting).toEqual([]);
	});

	it('crew cannot stop them → a notice on the session', async () => {
		const harness = createHarness();
		harness.crew.devFails = true;
		await harness.watch.handle({ type: 'dev', ref: REF, action: 'stop' });
		expect(harness.notices).toEqual(['Could not stop the dev servers.']);
	});

	it('stopped → nothing told: the page shows it', async () => {
		const harness = createHarness();
		await harness.watch.handle({ type: 'dev', ref: REF, action: 'stop' });
		expect(harness.calls).toEqual([`dev stop ${REF}`]);
		expect(harness.notices).toEqual([]);
	});
});

describe('DevWatch monitor', () => {
	it('a running server dies later → one fix offer; the next look makes none', async () => {
		const harness = createHarness();
		await harness.watch.monitor();
		expect(harness.offers).toEqual([]);
		harness.crew.rows = [createRow('api', { alive: false }), createRow('web')];
		await harness.watch.monitor();
		await harness.watch.monitor();
		expect(harness.offers).toEqual([REF]);
		expect(harness.store.state.devOffer?.servers).toEqual(['api']);
		expect(harness.notices).toEqual([]);
	});

	it('a poll that fires while the last look still runs → joins it: one offer', async () => {
		const harness = createHarness();
		await harness.watch.monitor();
		const slow = Promise.withResolvers<void>();
		const check = harness.crew.checkServers;

		harness.crew.checkServers = async (...args: Parameters<typeof check>) => {
			await slow.promise;

			return check(...args);
		};

		harness.crew.rows = [createRow('api', { alive: false }), createRow('web')];
		const first = harness.watch.monitor();
		const second = harness.watch.monitor();
		slow.resolve();
		await Promise.all([first, second]);
		expect(harness.calls.filter((call) => call === `check ${REF}`)).toHaveLength(2);
		await harness.watch.monitor();
		expect(harness.offers).toEqual([REF]);
	});

	it('servers down for one look only (a restart from a terminal) → never announced', async () => {
		const harness = createHarness();
		await harness.watch.monitor();
		harness.crew.rows = [createRow('api', { alive: false }), createRow('web', { alive: false })];
		await harness.watch.monitor();
		harness.crew.rows = [createRow('api'), createRow('web')];
		await harness.watch.monitor();
		await harness.watch.monitor();
		expect(harness.offers).toEqual([]);
	});

	it('a restarted server alive but not listening yet (slow boot) → quiet for a minute of looks, then announced', async () => {
		const harness = createHarness();
		await harness.watch.monitor();
		harness.crew.rows = [createRow('api', { listening: false }), createRow('web')];

		for (let i = 0; i < 6; i++) {
			await harness.watch.monitor();
			harness.clock.now += 10_000;
		}

		expect(harness.offers).toEqual([]);
		await harness.watch.monitor();
		expect(harness.offers).toEqual([REF]);
	});

	it('servers stopped (the worktree left crew dev status) → cleared quietly', async () => {
		const harness = createHarness();
		await harness.watch.monitor();
		harness.crew.routes = [];
		await harness.watch.monitor();
		expect(harness.store.state.devServers).toEqual({});
		expect(harness.offers).toEqual([]);
	});

	it('a server of an inactive session dies → no offer: crew owns its servers', async () => {
		const harness = createHarness();
		await harness.watch.monitor();
		harness.store.dispatch({ type: 'deactivate', ref: REF });
		harness.crew.rows = [createRow('api', { alive: false }), createRow('web')];
		await harness.watch.monitor();
		await harness.watch.monitor();
		expect(harness.offers).toEqual([]);
	});

	it('a start still being watched is left alone by the monitor', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'dev_start', ref: REF });
		await harness.watch.monitor();
		expect(harness.calls.filter((call) => call.startsWith('check'))).toEqual([]);
	});
});

describe('DevWatch fix', () => {
	it("crew's fix prompt → sent to that worktree's Claude", async () => {
		const harness = createHarness();
		await harness.watch.handle({ type: 'fix_dev', ref: REF, servers: ['api'] });
		const sent = harness.store.state.sessions[REF]?.stream.at(-1);
		expect(sent).toMatchObject({ kind: 'user', text: `fix prompt for ${REF}` });
		expect(harness.notices).toEqual([]);
	});

	it('no fix prompt in time → the evidence Voice OS has goes instead', async () => {
		const harness = createHarness();
		harness.crew.fixPromptFails = true;
		harness.store.dispatch({
			type: 'dev_servers',
			ref: REF,
			servers: [{ name: 'api', port: 3000, url: null, state: 'died', detail: 'exit 1' }],
			isSettled: false,
		});
		await harness.watch.handle({ type: 'fix_dev', ref: REF, servers: ['api'] });
		const sent = harness.store.state.sessions[REF]?.stream.at(-1);
		expect(sent?.kind === 'user' ? sent.text : '').toContain('- api (port 3000): died — exit 1');
	});

	it('a stopped session → its Claude is started for the fix', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'worker_exited', ref: REF, error: null });
		await harness.watch.handle({ type: 'fix_dev', ref: REF, servers: ['api'] });
		expect(harness.store.state.sessions[REF]?.status).toBe('starting');
		expect(harness.store.state.sessions[REF]?.queue[0]?.text).toBe(`fix prompt for ${REF}`);
	});
});

describe('DevWatch per machine', () => {
	it("this Mac's look → another machine's servers are never cleared", async () => {
		const harness = createHarness({ routes: [] });

		harness.store.dispatch({
			type: 'dev_servers',
			ref: 'vm1:store/main',
			servers: [{ name: 'api', port: 3000, url: null, state: 'running', detail: null }],
			isSettled: true,
		});
		await harness.watch.monitor();

		expect(harness.store.state.devServers['vm1:store/main']).toHaveLength(1);
	});

	it("a dev start for another machine's session → not this watch's to run", async () => {
		const harness = createHarness();

		await harness.watch.handle({ type: 'dev', ref: 'vm1:store/main', action: 'start' });

		expect(harness.calls).toEqual([]);
	});

	it('a machine out of reach → no look at all, nothing cleared or announced', async () => {
		const store = new Store();
		const calls: string[] = [];
		const watch = new DevWatch({
			store,
			crew: {
				readDevRoutes: async () => {
					calls.push('routes');

					return [];
				},
			} as unknown as DevCrew,
			isMine: (ref) => ref.startsWith('vm1:'),
			isAvailable: () => false,
		});

		await watch.monitor();

		expect(calls).toEqual([]);
	});
});

describe('DevWatch per machine, when the link fails', () => {
	const createRemoteWatch = (crew: Partial<DevCrew>, isAvailable = true) => {
		const store = new Store();
		// Anything told or offered about that machine's servers.
		const said: string[] = [];

		store.subscribe(({ input }) => {
			if (input.type === 'session_notice' || input.type === 'dev_offer') {
				said.push(input.type);
			}
		});
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				{
					ref: 'vm1:store/main',
					label: 'store/main',
					branch: '',
					cwd: '/w',
					dirs: [],
					isPinned: false,
				},
			],
		});
		store.dispatch({
			type: 'dev_servers',
			ref: 'vm1:store/main',
			servers: [{ name: 'api', port: 3000, url: null, state: 'running', detail: null }],
			isSettled: true,
		});
		store.dispatch({
			type: 'dev_servers',
			ref: 'store/main',
			servers: [{ name: 'web', port: 5173, url: null, state: 'running', detail: null }],
			isSettled: true,
		});

		const watch = new DevWatch({
			store,
			crew: crew as DevCrew,
			isMine: (ref) => ref.startsWith('vm1:'),
			isAvailable: () => isAvailable,
		});

		return { store, said, watch };
	};

	it('out of reach → its servers kept as they were, nothing said', async () => {
		const { store, said, watch } = createRemoteWatch({}, false);

		await watch.monitor();

		expect(store.state.devServers['vm1:store/main']).toHaveLength(1);
		expect(said).toEqual([]);
	});

	it('the link drops mid-look → nothing cleared, no crash announced', async () => {
		const { store, said, watch } = createRemoteWatch({
			readDevRoutes: async () =>
				[
					{ worktree: 'vm1:store/main', server_name: 'api', url: 'http://localhost:3000' },
				] as RouteRow[],
			checkServers: async () => {
				throw new Error('Build box went out of reach');
			},
		});

		await watch.monitor();

		expect(store.state.devServers['vm1:store/main']).toHaveLength(1);
		expect(said).toEqual([]);
	});

	it("another machine's look → this Mac's servers untouched", async () => {
		const { store, watch } = createRemoteWatch({ readDevRoutes: async () => [] });

		await watch.monitor();

		expect(store.state.devServers['store/main']).toHaveLength(1);
		expect(store.state.devServers['vm1:store/main'] ?? []).toEqual([]);
	});
});
