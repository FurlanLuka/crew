import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import type { CrewReply } from './api.js';
import {
	type CrewMachine,
	countFailed,
	describeWorkstreams,
	groupRepos,
	groupWorkstreams,
	isAllRead,
	listUnread,
} from './everywhere.js';
import type { CrewProject, CrewWorkstream, CrewWorktree } from './types.js';
import type { MachineRead } from './use-crew-everywhere.js';

const OK: CrewReply = { code: 0, stdout: '', stderr: '' };
const MACHINES: CrewMachine[] = [
	{ id: LOCAL_MACHINE, title: 'This Mac', isOffline: false },
	{ id: 'vm1', title: 'Build box', isOffline: false },
	{ id: 'vm2', title: 'GPU box', isOffline: true },
];

const read = <T>(
	machine: string,
	data: T | null,
	reply: CrewReply | null = OK,
): MachineRead<T> => ({
	machine,
	data,
	reply,
});

const WORKSTREAMS = readGolden<CrewWorkstream[]>('ls-workstreams.json');
const PROJECTS = readGolden<CrewProject[]>('ls-projects.json');
const WORKTREES = readGolden<CrewWorktree[]>('ls-worktrees-setup.json');

describe('groupWorkstreams', () => {
	const groups = groupWorkstreams(
		[read(LOCAL_MACHINE, WORKSTREAMS), read('vm1', WORKSTREAMS)],
		MACHINES,
	);

	it('the same ref on two machines → two rows in one project, each its own', () =>
		expect(groups.map((group) => [group.head, group.rows.map((row) => row.id)])).toEqual([
			[
				'store-front',
				['store-front/main', 'store-front/wrk1', 'vm1:store-front/main', 'vm1:store-front/wrk1'],
			],
			['admin', ['admin/main', 'vm1:admin/main']],
		]));

	it('only another machine is named', () =>
		expect(groups[1]?.rows.map((row) => row.sub.includes('Build box'))).toEqual([false, true]));

	it('another machine → named before its repos, where a narrow row does not cut it', () => {
		const sub = groups[1]?.rows[1]?.sub ?? '';

		expect(sub).toStartWith('Build box · ');
	});

	it('the failed ones → counted', () => expect(countFailed(groups)).toBe(2));

	it('not answered yet → nothing', () =>
		expect(groupWorkstreams([read<CrewWorkstream[]>(LOCAL_MACHINE, null, null)], MACHINES)).toEqual(
			[],
		));
});

describe('groupRepos', () => {
	it('per machine, a repo whose check failed marked there alone', () => {
		const groups = groupRepos({
			repos: [read(LOCAL_MACHINE, PROJECTS), read('vm1', PROJECTS)],
			worktrees: [read(LOCAL_MACHINE, WORKTREES), read<CrewWorktree[]>('vm1', [])],
			machines: MACHINES,
		});

		expect(groups.map((group) => group.head)).toEqual(['This Mac', 'Build box']);
		expect(
			groups.map((group) => group.rows.filter((row) => row.state).map((row) => row.id)),
		).toEqual([['store-api'], []]);
	});
});

describe('listUnread', () => {
	it('offline, or refused there → said by name; one that answered or is still asked → nothing', () => {
		expect(
			listUnread(
				[
					read(LOCAL_MACHINE, []),
					read('vm1', null, { code: 1, stdout: '', stderr: 'no such command' }),
				],
				MACHINES,
			),
		).toEqual(['Build box: no such command', 'GPU box is offline']);
		expect(listUnread([read(LOCAL_MACHINE, null, null)], MACHINES.slice(0, 1))).toEqual([]);
	});
});

describe('describeWorkstreams', () => {
	const REFUSED: CrewReply = { code: 1, stdout: '', stderr: 'Error: x' };
	const say = (reads: MachineRead<CrewWorkstream[]>[]) =>
		describeWorkstreams({ groups: groupWorkstreams(reads, MACHINES), reads });

	it('what runs and what failed, never that all is well', () =>
		expect(say([read(LOCAL_MACHINE, WORKSTREAMS)])).toBe(
			'3 workstreams · 1 running · 1 needs a look',
		));

	it('none: what they are, only once every machine said so', () => {
		const empty = read<CrewWorkstream[]>(LOCAL_MACHINE, []);

		expect(say([empty])).toContain('A set of repos to work in');
		expect(say([empty, read<CrewWorkstream[]>('vm1', null, null)])).toBe('Reading…');
		expect(say([empty, read<CrewWorkstream[]>('vm1', null, REFUSED)])).toBe(
			'Could not read them all',
		);
	});

	it('a machine that never answered → not all read; one that stopped answering still is', () => {
		expect(isAllRead([read('vm1', null, REFUSED)])).toBe(false);
		expect(isAllRead([read('vm1', WORKSTREAMS, REFUSED)])).toBe(true);
	});
});
