import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import { describeCost } from './readers.js';
import type { CrewProject, CrewWorkstream } from './types.js';
import {
	type PlanWorkstreamParams,
	describeBlocker,
	describeBoardLead,
	describeRepos,
	describeWorkstreamTags,
	groupByProject,
	listProjectWorkstreams,
	listWorkstreamsOf,
	planWorkstream,
	readWorkstreamName,
	toProblemRows,
} from './workstreams.js';

const golden = readGolden;

const ROWS = golden<CrewWorkstream[]>('ls-workstreams.json');
const POOL = golden<CrewProject[]>('ls-projects.json');

const byRef = (ref: string): CrewWorkstream => {
	const row = ROWS.find((candidate) => candidate.ref === ref);

	if (!row) {
		throw new Error(`no ${ref} in the golden`);
	}

	return row;
};

describe('the board from crew ls workstreams --json', () => {
	it('groups by project in the order crew lists them', () =>
		expect(
			groupByProject(ROWS).map((group) => [group.project, group.rows.map((row) => row.workstream)]),
		).toEqual([
			['store-front', ['main', 'wrk1']],
			['admin', ['main']],
			['chat', ['3fa9c1']],
		]));

	it('a direct repo is said so; a folder workstream is its folder and its title', () => {
		expect(describeRepos(byRef('store-front/main'))).toBe(
			'store-front · store-api · signals (direct)',
		);
		expect(describeRepos(byRef('chat/3fa9c1'))).toBe('folder /Users/dev');
		expect(readWorkstreamName(byRef('chat/3fa9c1'))).toBe('research');
		expect(readWorkstreamName(byRef('store-front/wrk1'))).toBe('wrk1');
	});

	it('state: a failure first, then setting up, then ready with what runs', () => {
		expect(describeWorkstreamTags(byRef('store-front/main'), POOL)).toEqual([
			{ text: 'ready', tone: 'good' },
			{ text: '3 servers running', tone: '' },
		]);
		expect(describeWorkstreamTags(byRef('store-front/wrk1'), POOL)).toEqual([
			{ text: '2 issues', tone: 'crit' },
		]);
		expect(
			describeWorkstreamTags(
				{
					...byRef('store-front/wrk1'),
					health: { at: '', issues: [byRef('store-front/wrk1').health!.issues[0]!] },
				},
				POOL,
			),
		).toEqual([{ text: 'store-api · install failed', tone: 'crit' }]);
		expect(describeWorkstreamTags(byRef('admin/main'), POOL)).toEqual([
			{ text: 'setting up…', tone: 'amber' },
		]);
		expect(describeWorkstreamTags(byRef('chat/3fa9c1'), POOL)).toEqual([
			{ text: 'ready', tone: 'good' },
		]);
	});

	it('the lead counts workstreams, projects and repos, then what needs you', () => {
		// The chat project's plain session is the server's, never counted as a project's workstream.
		expect(describeBoardLead(ROWS, 0)).toBe(
			'3 workstreams in 2 projects, over 3 repos. Nothing needs you.',
		);
		expect(describeBoardLead(ROWS.slice(0, 1), 1)).toBe(
			'1 workstream in 1 project, over 3 repos. One thing needs you.',
		);
	});

	it('the plain sessions of the chat project → never a project of the board or the picker', () => {
		expect(ROWS.some((row) => row.project === 'chat')).toBe(true);
		expect(groupByProject(listProjectWorkstreams(ROWS)).map((group) => group.project)).toEqual([
			'store-front',
			'admin',
		]);
	});

	it('a workstream with issues is a problem; a kept check from ls worktrees is too', () => {
		const rows = toProblemRows(ROWS, [
			{ ref: 'check/store-api', path: '/w', dev_running: false, installing: false, issues: [] },
			{ ref: 'store-front/main', path: '/w', dev_running: true, installing: false },
		]);

		expect(rows.map((row) => [row.ref, row.issues?.length ?? 0])).toEqual([
			['store-front/main', 0],
			['store-front/wrk1', 2],
			['admin/main', 0],
			['chat/3fa9c1', 0],
			['check/store-api', 0],
		]);
	});

	it('the workstreams a repo is in', () => {
		expect(listWorkstreamsOf(ROWS, 'store-api')).toEqual(['store-front/main', 'store-front/wrk1']);
		expect(listWorkstreamsOf(ROWS, 'signals')).toEqual(['store-front/main']);
		expect(listWorkstreamsOf(ROWS, 'infra-ops')).toEqual([]);
	});
});

describe('a new workstream → crew add workstream', () => {
	const base: PlanWorkstreamParams = {
		project: 'store-front',
		name: 'latency',
		picks: { 'store-front': 'worktree', 'store-api': 'worktree' },
		from: { kind: 'repos' },
		dir: '',
		title: '',
		pull: true,
	};

	it('the repos ticked, pulled first', () =>
		expect(planWorkstream(base)).toEqual({
			type: 'add_workstream',
			ref: 'store-front/latency',
			repos: ['store-front', 'store-api'],
			pull: true,
		}));

	it('direct repos go as --direct', () =>
		expect(planWorkstream({ ...base, picks: { signals: 'direct' }, pull: false })).toEqual({
			type: 'add_workstream',
			ref: 'store-front/latency',
			repos: ['signals'],
			direct: true,
		}));

	it('like another: its repos and overrides, no repos named', () =>
		expect(planWorkstream({ ...base, from: { kind: 'like', ref: 'store-front/main' } })).toEqual({
			type: 'add_workstream',
			ref: 'store-front/latency',
			like: 'store-front/main',
			pull: true,
		}));

	it('a folder: its path and title, never --pull', () =>
		expect(
			planWorkstream({ ...base, from: { kind: 'folder' }, dir: ' ~/notes ', title: 'Notes' }),
		).toEqual({
			type: 'add_workstream',
			ref: 'store-front/latency',
			dir: '~/notes',
			title: 'Notes',
		}));

	it.each([
		[{ project: ' ' }, 'Pick a project or name a new one.'],
		[{ name: '' }, 'Give it a name.'],
		[{ picks: {} }, 'Tick the repos it needs.'],
		[{ from: { kind: 'folder' } }, 'Name the folder it runs in.'],
		[
			{ picks: { 'store-front': 'worktree', signals: 'direct' } },
			'Direct and own-copy repos go in one at a time: make it with one kind, then add the other on its page.',
		],
	] as [Partial<PlanWorkstreamParams>, string][])('%j → no command: %s', (patch, why) => {
		expect(planWorkstream({ ...base, ...patch })).toBeNull();
		expect(describeBlocker({ ...base, ...patch })).toBe(why);
	});
});

describe('crew rm workstream --dry-run --json', () => {
	it('each checkout it takes, then the open tasks it closes', () =>
		expect(describeCost(golden('rm-workstream-dry-run.json'))).toEqual([
			{
				label: 'store-front/wrk1 · store-front',
				detail: '2 uncommitted files · 1 commit not on its base · 524 MB',
			},
			{ label: 'store-front/wrk1 · store-api', detail: 'nothing uncommitted · 210 MB' },
			{ label: '2 open tasks', detail: 'closed with it' },
		]));
});
