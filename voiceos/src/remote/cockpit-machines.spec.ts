import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CrewAdapter } from '../crew/adapter.js';
import { configureLog } from '../log.js';
import type { SessionManager } from '../sessions/manager.js';
import type { FirstRunState, WorktreeInfo } from '../shared/protocol.js';
import { Store } from '../state/store.js';
import { until } from '../../test/support/link.js';
import { createFirstRun } from '../memory/first-run.js';
import { connectMachines } from './cockpit-machines.js';

configureLog({ quiet: true });

describe('connectMachines', () => {
	it('a worktree not listed yet, activated → the real refresh lists it, then it is activated', async () => {
		const store = new Store();
		const worktree = (ref: string, isPinned = false): WorktreeInfo => ({
			ref,
			label: ref,
			branch: isPinned ? '' : `crew/${ref}`,
			cwd: isPinned ? '/h' : `/w/${ref}`,
			dirs: [],
			isPinned,
		});
		const machines = connectMachines({
			store,
			voiceDir: mkdtempSync(join(tmpdir(), 'voiceos-cockpit-')),
			home: '/h',
			mediaDir: '/h/media',
			secretsDir: '/h/secrets',
			attachmentsDir: '/h/attachments',
			crew: {
				listWorktrees: async () => [worktree('setup', true), worktree('checkout-api/main')],
			} as unknown as CrewAdapter,
			runCrew: async () => ({ code: 0, stdout: '', stderr: '' }),
			manager: { handle: () => undefined, listRunning: () => [] } as unknown as SessionManager,
			onStatusesChanged: () => undefined,
			open: () => ({ write: () => undefined, close: () => undefined }),
		});

		try {
			expect(store.state.sessions['checkout-api/main']).toBeUndefined();
			store.dispatch({ type: 'activate', ref: 'checkout-api/main' });
			await until(() => store.state.active.includes('checkout-api/main'), 'activated');
		} finally {
			machines.stop();
		}
	});
});

describe('the first run, from what crew lists', () => {
	const connect = async (
		listWorktrees: () => Promise<WorktreeInfo[]>,
		{ isBegun = false }: { isBegun?: boolean } = {},
	) => {
		const store = new Store();
		const firstRun = createFirstRun(store);
		const saved: FirstRunState[] = [];

		if (isBegun) {
			firstRun.begin();
		}

		let reads = 0;

		store.subscribe(({ input }) => {
			if (input.type === 'set_first_run') {
				saved.push(input.firstRun);
			}
		});

		const machines = connectMachines({
			store,
			voiceDir: mkdtempSync(join(tmpdir(), 'voiceos-cockpit-')),
			home: '/h',
			mediaDir: '/h/media',
			secretsDir: '/h/secrets',
			attachmentsDir: '/h/attachments',
			crew: {
				listWorktrees: () => {
					reads += 1;

					return listWorktrees();
				},
			} as unknown as CrewAdapter,
			runCrew: async () => ({ code: 0, stdout: '', stderr: '' }),
			manager: { handle: () => undefined, listRunning: () => [] } as unknown as SessionManager,
			onListed: firstRun.noteListed,
			onStatusesChanged: () => undefined,
			open: () => ({ write: () => undefined, close: () => undefined }),
		});

		try {
			for (const count of [1, 2]) {
				await machines.refreshWorktrees();
				await until(() => reads >= count, 'read');
			}
		} finally {
			machines.stop();
		}

		return { isOnboarded: firstRun.isOnboarded(), saved };
	};

	const listOne = async (): Promise<WorktreeInfo[]> => [
		{ ref: 'store-front/main', label: '', branch: '', cwd: '/w', dirs: [], isPinned: false },
	];

	it('a workstream there, from before the first run existed → over, saved once', async () =>
		expect(await connect(listOne)).toEqual({ isOnboarded: true, saved: ['done'] }));

	it('the one its setup is making → the setup goes on', async () =>
		expect(await connect(listOne, { isBegun: true })).toEqual({ isOnboarded: false, saved: [] }));

	it('nothing there → a first run', async () =>
		expect(await connect(async () => [])).toEqual({ isOnboarded: false, saved: [] }));

	it('crew could not be read → never taken for a first run', async () =>
		expect(await connect(() => Promise.reject(new Error('crew: not found')))).toEqual({
			isOnboarded: true,
			saved: [],
		}));
});

describe('a secret copy arriving on the main', () => {
	const setup = () => {
		const root = mkdtempSync(join(tmpdir(), 'voiceos-secret-in-'));
		const store = new Store();
		const machines = connectMachines({
			store,
			voiceDir: root,
			home: '/h',
			mediaDir: join(root, 'media'),
			secretsDir: join(root, 'secrets'),
			attachmentsDir: join(root, 'attachments'),
			crew: { listWorktrees: async () => [] } as unknown as CrewAdapter,
			runCrew: async () => ({ code: 0, stdout: '', stderr: '' }),
			manager: { handle: () => undefined, listRunning: () => [] } as unknown as SessionManager,
			onStatusesChanged: () => undefined,
			open: () => ({ write: () => undefined, close: () => undefined }),
		});
		const transferred: unknown[] = [];

		store.subscribe((stamped) => {
			if (stamped.input.type === 'secret_transferred') {
				transferred.push(stamped.input);
			}
		});

		return { root, store, machines, transferred };
	};

	const allowedRequest = {
		id: 's1',
		kind: 'secret' as const,
		from: 'store-front/main',
		to: 'vm1:checkout-api/main',
		at: 1,
	};
	const copy = { id: 's1', toRef: 'store-front/main', name: 'K.env', bytes: Buffer.from('K=v\n') };

	it('one the developer allowed, from the machine it was asked of → written here, only its path said', () => {
		const { root, store, machines, transferred } = setup();

		try {
			store.state.peerRequests.push(allowedRequest);
			machines.deliverSecret({ ...copy, source: 'vm1' });

			const path = join(root, 'secrets', 'store-front_main', 's1', 'K.env');

			expect(readFileSync(path, 'utf8')).toBe('K=v\n');
			expect(transferred).toEqual([
				{ type: 'secret_transferred', ref: 'store-front/main', id: 's1', path },
			]);
		} finally {
			machines.stop();
		}
	});

	it('nothing allowed it, or it came from another machine → dropped, nothing written', () => {
		const { root, store, machines, transferred } = setup();

		try {
			machines.deliverSecret({ ...copy, source: 'vm1' });
			store.state.peerRequests.push(allowedRequest);
			machines.deliverSecret({ ...copy, source: 'vm2' });

			expect(transferred).toEqual([]);
			expect(existsSync(join(root, 'secrets'))).toBe(false);
		} finally {
			machines.stop();
		}
	});
});
