import { describe, expect, it } from 'bun:test';
import { findGroupNamed, groupSessions, groupTasks } from './lists.js';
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

describe('groupSessions', () => {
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
	const GROUPS = [
		{
			id: 'g2',
			name: 'work',
			color: 'blue' as const,
			members: ['store-api/main', 'store-front/main'],
			size: 2,
		},
		{ id: 'g1', name: 'personal', color: 'pink' as const, members: ['chat/notes'], size: 1 },
	];
	const ACTIVE = ['store-api/main', 'store-front/main', 'chat/notes', 'vm1:signals/wrk1'];
	const params = {
		sessions: SESSIONS,
		machines: MACHINES,
		asks: [],
		denials: [],
		groups: GROUPS,
		active: ACTIVE,
	};
	const shape = (listing: ReturnType<typeof groupSessions>) =>
		listing.groups.map((group) => [group.head, group.rows.map((row) => row.id)]);

	it("each group in Chat's order, then the active ones in no group under Other, Setup ahead of them all and counted in none; inactive hidden", () => {
		const listing = groupSessions(params);

		expect(shape(listing)).toEqual([
			['Setup', ['setup']],
			['work', ['store-api/main', 'store-front/main']],
			['personal', ['chat/notes']],
			['Other', ['vm1:signals/wrk1']],
		]);
		expect(listing.named).toEqual([
			{ id: 'g2', name: 'work' },
			{ id: 'g1', name: 'personal' },
		]);
		expect([listing.active, listing.total, listing.isShowingAll]).toEqual([4, 6, false]);
	});

	it('needs you kept on its row; an offline machine said on its own row', () => {
		const rows = groupSessions(params).groups.flatMap((group) => group.rows);
		const api = rows.find((row) => row.id === 'store-api/main');
		const signals = rows.find((row) => row.id === 'vm1:signals/wrk1');

		expect([api?.tone, api?.state]).toEqual(['needs', 'Needs you']);
		expect(signals?.isOffline).toBe(true);
		expect(signals?.sub).toStartWith('studio-mini');
		expect(rows.find((row) => row.id === 'store-front/main')?.isOffline).toBeUndefined();
	});

	it('a session in Skip says so on its row; the others say nothing of their mode', () => {
		const rows = groupSessions({
			...params,
			sessions: SESSIONS.map((each) =>
				each.ref === 'store-api/main' ? { ...each, mode: 'skip' as const } : each,
			),
		}).groups.flatMap((group) => group.rows);

		expect(
			rows.filter((row) => row.sub.includes('skips permissions')).map((row) => row.id),
		).toEqual(['store-api/main']);
	});

	it('all → the inactive ones after, by machine as before, offering Activate', () => {
		const listing = groupSessions(params, { all: true });

		expect(shape(listing).slice(4)).toEqual([
			['This Mac · inactive', ['crew/main']],
			['studio-mini · inactive', ['vm1:admin/main']],
		]);
		expect(listing.groups[5]?.isOffline).toBe(true);
		expect(listing.groups[4]?.rows[0]?.action).toBe('activate');
		expect(listing.isShowingAll).toBe(true);
	});

	it('a group named, by id or as said → only that group', () => {
		expect(shape(groupSessions(params, { group: 'g1' }))).toEqual([['personal', ['chat/notes']]]);
		expect(groupSessions(params, { group: 'my Work sessions' }).only).toEqual({
			id: 'g2',
			name: 'work',
		});
	});

	it('a group named that is none → the usual list, and what was said kept', () => {
		const listing = groupSessions(params, { group: 'holiday' });

		expect(listing.missing).toBe('holiday');
		expect(listing.only).toBeNull();
		expect(listing.groups).toHaveLength(4);
	});

	it('no groups → the active ones under Active', () => {
		expect(shape(groupSessions({ ...params, groups: [] }))).toEqual([
			['Setup', ['setup']],
			['Active', ['store-api/main', 'store-front/main', 'chat/notes', 'vm1:signals/wrk1']],
		]);
	});

	it('a group whose members are none of the sessions listed → left out', () => {
		const listing = groupSessions({
			...params,
			groups: [{ id: 'g9', name: 'gone', members: ['x/main'], size: 1 }],
		});

		expect(listing.named).toEqual([]);
	});
});

describe('findGroupNamed', () => {
	it('by id, by name, by a part of it; nothing said → none', () => {
		const groups = [
			{ id: 'g1', name: 'Work', color: 'blue' as const, members: [], size: 1 },
			{ id: 'g2', name: 'side projects' as const, members: [], size: 1 },
		];

		expect(findGroupNamed(groups, 'g2')?.name).toBe('side projects');
		expect(findGroupNamed(groups, 'the work group')?.id).toBe('g1');
		expect(findGroupNamed(groups, 'side')?.id).toBe('g2');
		expect(findGroupNamed(groups, 'my sessions')).toBeNull();
	});
});
