import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import { connectMachines } from '../remote/cockpit-machines.js';
import { CrewAdapter } from '../crew/adapter.js';
import { Store } from '../state/store.js';
import type { Gone } from '../shared/crew-lines.js';
import type { SessionManager } from './manager.js';
import { createRemovedSweep, followRemovals } from './removed.js';

configureLog({ quiet: true });

const REMOVED = { movedTo: null };

const createHarness = ({ held, gone }: { held: string[]; gone: string[] }) => {
	const asked: string[] = [];
	const ended: string[] = [];
	let endings = 0;
	const sweep = createRemovedSweep({
		listHeld: () => held,
		readGone: async (ref) => {
			asked.push(ref);

			return gone.includes(ref) ? REMOVED : null;
		},
		end: (ref) => ended.push(ref),
		onEnded: () => {
			endings += 1;
		},
	});

	return { sweep, asked, ended, endingsOf: () => endings };
};

describe('createRemovedSweep', () => {
	it('listed → never asked about', async () => {
		const { sweep, asked, ended, endingsOf } = createHarness({
			held: ['store-front/main'],
			gone: ['store-front/main'],
		});

		await sweep([{ ref: 'store-front/main' }]);

		expect(asked).toEqual([]);
		expect(ended).toEqual([]);
		expect(endingsOf()).toBe(0);
	});

	it('not listed, but crew still has it → left running', async () => {
		const { sweep, asked, ended } = createHarness({ held: ['store-front/main'], gone: [] });

		await sweep([]);

		expect(asked).toEqual(['store-front/main']);
		expect(ended).toEqual([]);
	});

	it('gone from crew → ended, and the list is read again once', async () => {
		const { sweep, ended, endingsOf } = createHarness({
			held: ['store-front/main', 'signals/main', 'admin/main'],
			gone: ['store-front/main', 'admin/main'],
		});

		await sweep([{ ref: 'signals/main' }]);

		expect(ended).toEqual(['store-front/main', 'admin/main']);
		expect(endingsOf()).toBe(1);
	});

	it('a listing while one is still asked about → not asked twice', async () => {
		const { sweep, asked } = createHarness({ held: ['store-front/main'], gone: [] });

		await Promise.all([sweep([]), sweep([])]);
		expect(asked).toEqual(['store-front/main']);

		await sweep([]);
		expect(asked).toHaveLength(2);
	});

	it('crew cannot be run → nothing ends, and the next listing asks again', async () => {
		let hasFailed = false;
		const ended: string[] = [];
		const sweep = createRemovedSweep({
			listHeld: () => ['store-front/main'],
			readGone: async () => {
				if (!hasFailed) {
					hasFailed = true;
					throw new Error('spawn crew ENOENT');
				}

				return REMOVED;
			},
			end: (ref) => ended.push(ref),
		});

		await sweep([]);
		expect(ended).toEqual([]);

		await sweep([]);
		expect(ended).toEqual(['store-front/main']);
	});

	it('crew fails on one → the others are asked about all the same', async () => {
		const ended: string[] = [];
		const sweep = createRemovedSweep({
			listHeld: () => ['store-front/main', 'signals/main'],
			readGone: async (ref) => {
				if (ref === 'store-front/main') {
					throw new Error('timed out');
				}

				return REMOVED;
			},
			end: (ref) => ended.push(ref),
		});

		await sweep([]);
		expect(ended).toEqual(['signals/main']);
	});
});

describe('createRemovedSweep, an ending that fails', () => {
	it('→ the others end all the same, and nothing is thrown', async () => {
		const ended: string[] = [];
		let endings = 0;
		const sweep = createRemovedSweep({
			listHeld: () => ['store-front/main', 'signals/main'],
			readGone: async () => REMOVED,
			end: (ref) => {
				if (ref === 'store-front/main') {
					throw new Error('ENOSPC');
				}

				ended.push(ref);
			},
			onEnded: () => {
				endings += 1;
			},
		});

		await sweep([]);
		expect(ended).toEqual(['signals/main']);
		expect(endings).toBe(1);
	});
});

describe('followRemovals, after each listing of a real crew adapter', () => {
	const refresh = async (show: { code: number; stderr: string }, isListed = true) => {
		const calls: string[] = [];
		const crew = new CrewAdapter(async (args) => {
			if (args[0] === 'show') {
				return { stdout: '', ...show };
			}

			return isListed
				? { code: 0, stdout: '[]', stderr: '' }
				: { code: 1, stdout: '', stderr: 'Error: disk full' };
		});
		const manager = {
			handle: () => undefined,
			listRunning: () => [],
			listHeld: () => ['store-front/main'],
			endGone: (ref: string, { movedTo }: Gone) => calls.push(`end ${ref}, now ${movedTo}`),
			stopMisplaced: () => calls.push('misplaced'),
		} as unknown as SessionManager;
		const follow = followRemovals({
			crew,
			readManager: () => manager,
			onEnded: () => calls.push('read again'),
			onMoved: (ref) => calls.push(`goes on as ${ref}`),
		});
		const swept: Promise<void>[] = [];
		const machines = connectMachines({
			store: new Store(),
			voiceDir: mkdtempSync(join(tmpdir(), 'voiceos-removed-')),
			home: '/h',
			mediaDir: '/h/media',
			secretsDir: '/h/secrets',
			attachmentsDir: '/h/attachments',
			crew,
			runCrew: async () => ({ code: 0, stdout: '', stderr: '' }),
			manager,
			onListed: (listed) => void swept.push(follow(listed)),
			onStatusesChanged: () => undefined,
			open: () => ({ write: () => undefined, close: () => undefined }),
		});

		try {
			await machines.refreshWorktrees();
			await Promise.all(swept);
		} finally {
			machines.stop();
		}

		return calls;
	};

	it('crew says it is not there → its session ends', async () =>
		expect(await refresh({ code: 1, stderr: "Error: project 'store-front' not found" })).toEqual([
			'misplaced',
			'end store-front/main, now null',
			'read again',
		]));

	it('crew says it has another name → its session ends, and goes on under that one', async () =>
		expect(
			await refresh({
				code: 1,
				stderr:
					"Error: project 'store-front' has no workstream 'main': it is 'cart' now (have: cart)",
			}),
		).toEqual([
			'misplaced',
			'end store-front/main, now store-front/cart',
			'goes on as store-front/cart',
			'read again',
		]));

	it('kept on the page’s side alone → asked about too', async () => {
		const ended: string[] = [];
		const follow = followRemovals({
			crew: { readGone: async () => REMOVED },
			readManager: () => ({
				listHeld: () => [],
				endGone: (ref) => void ended.push(ref),
				stopMisplaced: () => undefined,
			}),
			listKept: () => ['signals/main', 'admin/main'],
		});

		await follow([{ ref: 'admin/main' }]);
		expect(ended).toEqual(['signals/main']);
	});

	it('missing from the list, but crew has it → left running', async () =>
		expect(await refresh({ code: 0, stderr: '' })).toEqual(['misplaced']));

	it('the listing itself failed → nothing is asked or ended', async () =>
		expect(
			await refresh({ code: 1, stderr: "Error: project 'store-front' not found" }, false),
		).toEqual([]));
});
