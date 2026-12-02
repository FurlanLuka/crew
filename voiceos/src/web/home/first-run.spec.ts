import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import type { CrewSetupStatus } from '../setup/types.js';
import {
	describeReady,
	firstStepFor,
	isCleanFinish,
	listRunnerRows,
	planFirstWorkstream,
	progressOf,
	toAddCommand,
} from './first-run.js';
import { readCheckouts } from '../setup/readers.js';

const status = (name: string): CrewSetupStatus => readGolden<CrewSetupStatus>(`${name}.json`);

const rowText = (doc: CrewSetupStatus | null): string[] =>
	listRunnerRows(doc).map(
		(row) =>
			`${row.project} ${row.state} [${row.steps.map((step) => `${step.name}:${step.state}`).join(', ')}] ${row.side}`,
	);

describe('where the first run starts after the opening', () => {
	it('nothing added → pick repos; repos already here → make a workstream', () => {
		expect(firstStepFor([])).toBe('repos');
		expect(firstStepFor([{ name: 'store-front', path: '/code/store-front', remote: '' }])).toBe(
			'workstream',
		);
	});
});

describe('planFirstWorkstream', () => {
	const plan = { project: 'store', workstream: 'main', repos: ['store-api'], exists: false };

	it('no project, no name or no repo ticked → nothing to run', () => {
		expect(planFirstWorkstream({ ...plan, project: '' })).toEqual([]);
		expect(planFirstWorkstream({ ...plan, workstream: '' })).toEqual([]);
		expect(planFirstWorkstream({ ...plan, repos: [] })).toEqual([]);
	});

	it('a new workstream → made with its repos (its main session comes with it)', () =>
		expect(planFirstWorkstream(plan)).toEqual([
			{ type: 'add_workstream', ref: 'store/main', repos: ['store-api'] },
		]));

	it('one crew has already → never made twice', () =>
		expect(planFirstWorkstream({ ...plan, exists: true })).toEqual([]));
});

describe('a checkout found on this Mac, added (crew add project --scan golden)', () => {
	const found = readCheckouts(readGolden<unknown>('scan-checkouts.json'));

	it('with a remote → a fresh clone of it, never the checkout itself', () =>
		expect(toAddCommand(found.find((row) => row.name === 'checkout-api')!)).toEqual({
			type: 'add_project',
			name: 'checkout-api',
			url: found.find((row) => row.name === 'checkout-api')!.remote,
		}));
	it('no remote → used where it is', () => {
		const local = found.find((row) => row.name === 'infra-ops')!;

		expect(local.remote).toBe('');
		expect(toAddCommand(local)).toEqual({
			type: 'add_project',
			name: 'infra-ops',
			path: local.path,
		});
	});
});

describe("a workstream being made, as the first run draws it (crew's setup status goldens)", () => {
	it('ok → every row ready with its steps done; moves on by itself', () => {
		const doc = status('setup-status-ok');

		expect(rowText(doc)).toEqual([
			'store-front ok [checkout:ok, pnpm install:ok, smoke web:ok] ready',
		]);
		expect(progressOf(doc)).toBe(1);
		expect(isCleanFinish(doc)).toBe(true);
	});

	it('failed → that row failed, the rest ready; never moves on by itself', () => {
		const doc = status('setup-status-failed');
		const rows = listRunnerRows(doc);

		expect(rows.map((row) => `${row.project} ${row.state} ${row.side}`)).toContain(
			'store-api failed failed',
		);
		expect(progressOf(doc)).toBe(1);
		expect(isCleanFinish(doc)).toBe(false);
	});

	it('starting → the running step names the row; a project with no step yet waits', () => {
		const doc = status('setup-status-starting');

		expect(rowText(doc)).toEqual([
			'store-front running [checkout:ok, pnpm install:wait] pnpm install',
			'store-api waiting [] waiting',
		]);
		// store-front: one of its two listed steps done, out of three counting the one to come.
		expect(progressOf(doc)).toBeCloseTo((1 / 3 + 0) / 2);
		expect(isCleanFinish(doc)).toBe(false);
	});

	it('an interrupted runner is a failed one', () => {
		const doc = status('setup-status-ok');
		const interrupted = {
			...doc,
			projects: doc.projects.map((project) => ({ ...project, state: 'interrupted' })),
		};

		expect(listRunnerRows(interrupted).map((row) => row.state)).toEqual(['failed']);
		expect(isCleanFinish(interrupted)).toBe(false);
	});

	it('not read yet, or nothing started → no rows, no progress, never moves on', () => {
		expect(listRunnerRows(null)).toEqual([]);
		expect(progressOf(null)).toBe(0);
		expect(isCleanFinish(null)).toBe(false);
		expect(isCleanFinish(status('setup-status-none'))).toBe(false);
	});
});

describe('what the last step says', () => {
	const ok = status('setup-status-ok');
	const failed = status('setup-status-failed');

	it('every repo installed → counted, Voice OS first', () =>
		expect(describeReady(ok)).toEqual({
			lead: '1 repo checked out and installed.',
			isNothingInstalled: false,
		}));

	it('one failed among them → how many installed and which failed', () =>
		expect(describeReady(failed)).toEqual({
			lead: '1 of 2 repos installed; store-api failed: Set up shows it.',
			isNothingInstalled: false,
		}));

	it('nothing installed → said plainly, Set up first', () => {
		const none = {
			...ok,
			projects: ok.projects.map((project) => ({ ...project, state: 'failed' })),
		};

		expect(describeReady(none)).toEqual({
			lead: 'Nothing installed; store-front failed: Set up shows it.',
			isNothingInstalled: true,
		});
	});
});
