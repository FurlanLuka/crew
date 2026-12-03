import { describe, expect, it } from 'bun:test';
import { groupSessions, groupTasks, pickStart } from './lists.js';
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
	it('this Mac first, then each machine; tasks and setup left out; inactive ones offer Activate', () => {
		const groups = groupSessions({
			sessions: [
				summary('store-front/main'),
				summary('crew/main', { isActive: false, status: 'stopped' }),
				summary('store-front/main#1'),
				summary('setup', { kind: 'setup' }),
				summary('vm1:signals/wrk1'),
			],
			machines: MACHINES,
			asks: [],
			denials: [],
		});

		expect(
			groups.map((group) => [
				group.head,
				group.isOffline ?? false,
				group.rows.map((row) => row.action),
			]),
		).toEqual([
			['This Mac', false, ['open', 'activate']],
			['studio-mini', true, ['open']],
		]);
	});
});

describe('pickStart', () => {
	it('what needs you first, else the first active workstream, else Sessions', () => {
		expect(pickStart([], [summary('chat/x'), summary('a/main')])).toEqual({
			kind: 'session',
			ref: 'a/main',
		});
		expect(pickStart([], [])).toEqual({ kind: 'list', list: 'sessions' });
	});
});
