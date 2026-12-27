import { describe, expect, it } from 'bun:test';
import type { ApiDevServer } from '../../api/schema.js';
import {
	hasInstallFailed,
	isJobUnsettled,
	listRepoChecks,
	listWorkstreamChecks,
	type SetupCheck,
} from './setup-checks.js';
import type { CrewCheckStatus, CrewProject, CrewSetupStatus, CrewWorkstream } from './types.js';

const REPO = {
	name: 'store-front',
	remote: 'git@github.com:acme/store-front.git',
	dev_servers: [{ name: 'web', port: 5173, command: 'npm run start' }],
} as CrewProject;

const check = (given: Partial<CrewCheckStatus>) =>
	({
		project: 'store-front',
		state: 'none',
		health: null,
		projects: [],
		...given,
	}) as CrewCheckStatus;

const issue = (stage: string) => ({ stage, project: 'store-front', detail: 'npm ERR! 404' });

const linesOf = (checks: SetupCheck[]) =>
	Object.fromEntries(checks.map(({ id, state, says }) => [id, `${state}: ${says}`]));

const repoChecks = (given: Partial<Parameters<typeof listRepoChecks>[0]>) =>
	linesOf(
		listRepoChecks({
			name: 'store-front',
			pool: [REPO],
			status: null,
			isCrewWorking: true,
			...given,
		}),
	);

describe('listRepoChecks', () => {
	it('named, not added yet → on its way, the rest waits', () =>
		expect(repoChecks({ pool: [] })).toEqual({
			added: 'running: Setup adds it first',
			server: 'waiting: Setup looks for one',
			check: 'waiting: In a fresh copy, before anything relies on it',
		}));

	it('checked → each says what came of it', () => {
		const lines = repoChecks({ status: check({ state: 'passed' }) });

		expect(lines.added).toBe('ok: git@github.com:acme/store-front.git');
		expect(lines.server).toStartWith('ok: web');
		expect(lines.check).toBe('ok: It installs and runs from a fresh copy');
	});

	it('its check failed → why', () => {
		const status = check({ state: 'failed', health: { at: '', issues: [issue('install')] } });

		expect(repoChecks({ status }).check).toStartWith('failed: ');
		expect(repoChecks({ status }).check).toContain('install');
	});

	it('no dev server → none only once Setup has looked', () => {
		const pool = [{ ...REPO, dev_servers: [] }];

		expect(repoChecks({ pool }).server).toBe('waiting: Setup looks for one');
		expect(repoChecks({ pool, isCrewWorking: false }).server).toBe('ok: None, which is fine');
	});
});

describe('listWorkstreamChecks', () => {
	const ROW = {
		ref: 'store-front/main',
		repos: [{ name: 'store-front', mode: 'worktree' }],
		installing: false,
	} as CrewWorkstream;
	const server = (state: ApiDevServer['state']): ApiDevServer => ({
		name: 'web',
		port: 4200,
		url: 'http://localhost:4200',
		state,
		detail: null,
	});
	const checksOf = (given: Partial<Parameters<typeof listWorkstreamChecks>[0]>) =>
		linesOf(
			listWorkstreamChecks({
				row: ROW,
				status: null,
				servers: [],
				hasServers: true,
				isCrewWorking: true,
				...given,
			}),
		);

	it.each([
		['not made yet', null, 'waiting: Setup makes it next'],
		['installing', { ...ROW, installing: true }, 'running: Installing'],
		['installed', ROW, 'ok: store-front'],
		[
			'only its dev server failed',
			{ ...ROW, health: { at: '', issues: [issue('smoke')] } },
			'ok: store-front',
		],
	])('%s → its install line', (_, row, line) => expect(checksOf({ row }).install).toBe(line));

	it('its runner died, which crew only says of its installs → failed, never installed', () => {
		const status = {
			projects: [{ project: 'store-front', state: 'interrupted', steps: [], issues: [] }],
		} as unknown as CrewSetupStatus;

		expect(checksOf({ status }).install).toBe('failed: store-front was cut short');
	});

	it('cut short while its dev server was tried → installed all the same', () => {
		const status = {
			projects: [
				{ project: 'store-front', state: 'interrupted', steps: [], issues: [issue('smoke')] },
			],
		} as unknown as CrewSetupStatus;

		expect(checksOf({ status }).install).toBe('ok: store-front');
	});

	it('not in crew, and Setup is done → no promise that it comes', () =>
		expect(checksOf({ row: null, isCrewWorking: false }).install).toBe('waiting: Not in crew'));

	it('its install failed → failed, with why', () => {
		const row = { ...ROW, health: { at: '', issues: [issue('install')] } };

		expect(checksOf({ row }).install).toStartWith('failed: ');
	});

	it.each<[string, ApiDevServer[], string]>([
		['not started', [], 'waiting: Not started'],
		['starting', [server('starting')], 'running: web is starting'],
		['up', [server('running')], 'ok: web · localhost:4200'],
		['stopped', [server('died')], 'failed: web stopped'],
	])('its dev server %s', (_, servers, line) => expect(checksOf({ servers }).running).toBe(line));

	it('no dev server in its repos → no line about one', () =>
		expect(Object.keys(checksOf({ hasServers: false }))).toEqual(['install']));
});

describe('isJobUnsettled', () => {
	const JOB = { ref: 'store-front/main', repos: ['store-front'] };
	const smoke = [{ stage: 'smoke' }];

	it.each([
		['at rest', { ref: 'store-front/main', installing: false }, false],
		['installing', { ref: 'store-front/main', installing: true }, true],
		['its repo is being checked', { ref: 'check/store-front', installing: true }, true],
		[
			'its repo failed its check, on the dev server too',
			{ ref: 'check/store-front', installing: false, issues: smoke },
			true,
		],
		[
			'a dev server that stopped later → its session’s to show',
			{ ref: 'store-front/main', installing: false, issues: smoke },
			false,
		],
		['another workstream installs', { ref: 'signals/main', installing: true }, false],
	])('%s', (_, row, isOpen) => expect(isJobUnsettled([row], JOB)).toBe(isOpen));
});

describe('hasInstallFailed', () => {
	it.each([
		['it ran', 'ok', [], false],
		['only its dev server did not come up', 'failed', ['smoke'], false],
		['its install failed', 'failed', ['install'], true],
		['cut short', 'interrupted', [], true],
		['cut short at its dev server', 'interrupted', ['smoke'], false],
	] as const)('%s → %p', (_, state, stages, hasFailed) =>
		expect(hasInstallFailed({ state, issues: stages.map(issue) })).toBe(hasFailed),
	);
});
