import { describe, expect, it } from 'bun:test';
import { groupTasks, listSessions } from './lists.js';
import { MACHINES, summary, task } from './spec-fixtures.js';

describe('groupTasks', () => {
	it('needs you, working and done, not started — newest first in each; closed ones left out', () => {
		const groups = groupTasks([
			task(1),
			task(2, { isRunning: true, status: 'working' }),
			task(3, { status: 'needs_you' }),
			task(4, { status: 'done' }),
			task(5, { status: 'done', isClosed: true }),
		]);

		expect(groups.map((group) => [group.head, group.rows.map((row) => row.id)])).toEqual([
			['needs you', ['store-front/main#3']],
			['working and done', ['store-front/main#4', 'store-front/main#2']],
			['not started', ['store-front/main#1']],
		]);
		expect(groups[2]?.rows[0]?.action).toBe('start');
	});
});

describe('listSessions', () => {
	const SESSIONS = [
		summary('store-front/main'),
		summary('crew/main', { isActive: false, status: 'stopped' }),
		summary('store-front/main#1'),
		summary('setup', { kind: 'setup' }),
		summary('vm1:signals/wrk1'),
		summary('store-api/main', { status: 'blocked' }),
		summary('chat/notes'),
		summary('vm1:admin/main', { isActive: false, status: 'stopped' }),
	];
	const ACTIVE = ['store-api/main', 'store-front/main', 'chat/notes', 'vm1:signals/wrk1'];
	const params = {
		sessions: SESSIONS,
		machines: MACHINES,
		asks: [],
		denials: [],
		active: ACTIVE,
	};
	const shape = (listing: ReturnType<typeof listSessions>) =>
		listing.groups.map((group) => [group.head, group.rows.map((row) => row.id)]);

	it('Setup, then the active ones in the order they were activated; inactive hidden', () => {
		const listing = listSessions(params);

		expect(shape(listing)).toEqual([
			['Setup', ['setup']],
			['Active', ACTIVE],
		]);
		expect([listing.active, listing.total, listing.isShowingAll]).toEqual([4, 6, false]);
	});

	it('needs you kept on its row; an offline machine said on its own row', () => {
		const rows = listSessions(params).groups.flatMap((group) => group.rows);
		const api = rows.find((row) => row.id === 'store-api/main');
		const signals = rows.find((row) => row.id === 'vm1:signals/wrk1');

		expect([api?.tone, api?.state]).toEqual(['needs', 'Needs you']);
		expect(signals?.isOffline).toBe(true);
		expect(signals?.sub).toStartWith('studio-mini');
		expect(rows.find((row) => row.id === 'store-front/main')?.isOffline).toBeUndefined();
	});

	it('a session in Skip says so on its row; the others say nothing of their mode', () => {
		const rows = listSessions({
			...params,
			sessions: SESSIONS.map((each) =>
				each.ref === 'store-api/main' ? { ...each, mode: 'skip' as const } : each,
			),
		}).groups.flatMap((group) => group.rows);

		expect(
			rows.filter((row) => row.sub.includes('skips permissions')).map((row) => row.id),
		).toEqual(['store-api/main']);
	});

	it('all → the inactive ones after, by machine, offering Activate', () => {
		const listing = listSessions(params, { all: true });

		expect(shape(listing).slice(2)).toEqual([
			['This Mac · inactive', ['crew/main']],
			['studio-mini · inactive', ['vm1:admin/main']],
		]);
		expect(listing.groups[3]?.isOffline).toBe(true);
		expect(listing.groups[2]?.rows[0]?.action).toBe('activate');
		expect(listing.isShowingAll).toBe(true);
	});
});
