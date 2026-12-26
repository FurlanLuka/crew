import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import { describeCost } from './readers.js';
import type { CrewWorkstream } from './types.js';
import {
	describeNewWorkstream,
	describeRepos,
	listProjectWorkstreams,
	listWorkstreamsOf,
	planWorkstream,
	readWorkstreamName,
	readWorkstreamState,
	suggestProject,
	toWorktreeRow,
} from './workstreams.js';

const golden = readGolden;

const ROWS = golden<CrewWorkstream[]>('ls-workstreams.json');

const byRef = (ref: string): CrewWorkstream => {
	const row = ROWS.find((candidate) => candidate.ref === ref);

	if (!row) {
		throw new Error(`no ${ref} in the golden`);
	}

	return row;
};

describe('a workstream from crew ls workstreams --json', () => {
	it('a direct repo is said so; a folder workstream is its folder and its title', () => {
		expect(describeRepos(byRef('store-front/main'))).toBe(
			'store-front, store-api, signals (direct)',
		);
		expect(describeRepos(byRef('chat/3fa9c1'))).toBe('folder /Users/dev');
		expect(readWorkstreamName(byRef('chat/3fa9c1'))).toBe('research');
		expect(readWorkstreamName(byRef('store-front/wrk1'))).toBe('store-front/wrk1');
	});

	it('state → a failure first, then setting up, then what runs', () => {
		const broken = byRef('store-front/wrk1');
		const [issue] = broken.health?.issues ?? [];

		expect(readWorkstreamState(broken)).toEqual({ kind: 'failed', text: '2 issues' });
		expect(
			readWorkstreamState({ ...broken, health: { at: '', issues: issue ? [issue] : [] } }),
		).toEqual({ kind: 'failed', text: 'store-api install failed' });
		expect(readWorkstreamState(byRef('admin/main')).kind).toBe('installing');
		expect(readWorkstreamState(byRef('store-front/main')).kind).toBe('running');
		expect(readWorkstreamState({ ...byRef('store-front/main'), dev_running: false }).kind).toBe(
			'stopped',
		);
		expect(readWorkstreamState(byRef('chat/3fa9c1')).kind).toBe('folder');
	});

	it('the plain sessions of the chat project → never a workstream of the page', () => {
		expect(ROWS.some((row) => row.project === 'chat')).toBe(true);
		expect(listProjectWorkstreams(ROWS).map((row) => row.ref)).toEqual([
			'store-front/main',
			'store-front/wrk1',
			'admin/main',
		]);
	});

	it('its health → the issues the servers card reads', () => {
		expect(toWorktreeRow(byRef('store-front/wrk1')).issues).toHaveLength(2);
		expect(toWorktreeRow(byRef('store-front/main'))).not.toHaveProperty('issues');
	});

	it('the workstreams a repo is in', () => {
		expect(listWorkstreamsOf(ROWS, 'store-api')).toEqual(['store-front/main', 'store-front/wrk1']);
		expect(listWorkstreamsOf(ROWS, 'infra-ops')).toEqual([]);
	});
});

describe('planWorkstream', () => {
	const FORM = { project: ' store-front ', name: 'latency', repos: ['store-front', 'store-api'] };

	it('a project, a name and its repos → crew add workstream, bases pulled first', () =>
		expect(planWorkstream(FORM)).toEqual({
			type: 'add_workstream',
			ref: 'store-front/latency',
			repos: ['store-front', 'store-api'],
			pull: true,
		}));

	it.each([[{ project: ' ' }], [{ name: '' }], [{ repos: [] }]])('%j → not one yet', (patch) =>
		expect(planWorkstream({ ...FORM, ...patch })).toBeNull(),
	);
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

describe('the new workstream form', () => {
	it('the project → one that holds every picked repo, else the first repo’s name', () => {
		expect(suggestProject(ROWS, ['store-api', 'store-front'])).toBe('store-front');
		expect(suggestProject(ROWS, ['billing'])).toBe('billing');
		// Held apart, by no one workstream.
		expect(suggestProject(ROWS, ['billing', 'store-front'])).toBe('billing');
		expect(suggestProject(ROWS, [])).toBe('');
	});

	it('crew has not said what there is → no guess, so never a second project by mistake', () =>
		expect(suggestProject(null, ['store-api'])).toBe(''));

	it('only one project there is → that one, never the chat project', () => {
		const rows = ROWS.filter((row) => row.project !== 'admin');

		expect(suggestProject(rows, ['billing'])).toBe('store-front');
	});

	it('the line under it → the next thing missing, then what it makes', () => {
		const plan = { project: '', name: '', repos: [] as string[] };

		expect(describeNewWorkstream(plan)).toBe('Pick the repos to work in.');
		expect(describeNewWorkstream({ ...plan, repos: ['store-api'] })).toBe('Give it a name.');
		expect(describeNewWorkstream({ ...plan, repos: ['store-api'], name: 'wrk2' })).toBe(
			'Give it a project to be listed under.',
		);
		expect(
			describeNewWorkstream({ project: 'store-front', name: 'wrk2', repos: ['store-api'] }),
		).toBe('Makes store-front/wrk2 and installs it.');
	});
});
