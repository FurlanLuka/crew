import { describe, expect, it } from 'bun:test';
import type { ApiDevServer, ApiWorkstream } from '../../api/schema.js';
import type { CrewProject, CrewProjectStatus, CrewSetupStatus } from '../crew/types.js';
import {
	countServers,
	describeBehind,
	describeDone,
	describeGoOn,
	describeNextAsk,
	describeStep,
	findFirstProject,
	listNextWords,
	type SetupFacts,
	setupStepOf,
} from './steps.js';

const status = (project: Partial<CrewProjectStatus> = {}, isRunning = false): CrewSetupStatus => ({
	ref: 'store-front/main',
	running: isRunning,
	failed: false,
	projects: [{ project: 'store-front', state: 'ok', steps: [], issues: [], ...project }],
	health: null,
});

const server = (state: ApiDevServer['state']): ApiDevServer => ({
	name: 'web',
	port: 4200,
	url: 'http://localhost:4200',
	state,
	detail: null,
});

const issue = (stage: string) => ({ stage, project: 'store-front', detail: 'exit 1' });

// Nothing set up yet, nothing said.
const START: SetupFacts = {
	label: null,
	status: null,
	serverCount: null,
	servers: [],
	claude: 'ready',
	isCrewWorking: false,
	isCrewAsking: false,
	isServerSkipped: false,
};

const INSTALLED: SetupFacts = {
	...START,
	label: 'store-front',
	status: status(),
	serverCount: 1,
};

describe('setupStepOf', () => {
	it.each<[string, SetupFacts, string]>([
		['no workstream', START, 'repo'],
		['made, its installs not read', { ...INSTALLED, status: null }, 'repo'],
		[
			'made, no runner has written yet',
			{ ...INSTALLED, status: { ...status(), projects: [] } },
			'repo',
		],
		['installing', { ...INSTALLED, status: status({ state: 'running' }, true) }, 'repo'],
		[
			'its install failed',
			{ ...INSTALLED, status: status({ state: 'failed', issues: [issue('install')] }) },
			'repo',
		],
		[
			'its install was cut short',
			{ ...INSTALLED, status: status({ state: 'interrupted' }) },
			'repo',
		],
		['installed, no server up', INSTALLED, 'server'],
		[
			'installed, only its server failed to come up',
			{ ...INSTALLED, status: status({ state: 'failed', issues: [issue('smoke')] }) },
			'server',
		],
		['its server is starting', { ...INSTALLED, servers: [server('starting')] }, 'server'],
		['its server died', { ...INSTALLED, servers: [server('died')] }, 'server'],
		['one of two runs', { ...INSTALLED, servers: [server('running'), server('died')] }, 'server'],
		[
			'it runs, Setup still talks',
			{ ...INSTALLED, servers: [server('running')], isCrewWorking: true },
			'server',
		],
		[
			'it runs, Setup waits on an answer',
			{ ...INSTALLED, servers: [server('running')], isCrewAsking: true },
			'server',
		],
		['it runs, Setup is done', { ...INSTALLED, servers: [server('running')] }, 'talk'],
		['none, and gone past', { ...INSTALLED, serverCount: 0, isServerSkipped: true }, 'talk'],
	])('%s → %s', (_, facts, step) => expect(setupStepOf(facts)).toBe(step as never));
});

describe('describeStep', () => {
	it.each<[string, Partial<SetupFacts>, string]>([
		['nothing begun', {}, 'Tell Setup which repo to start with, or ask it to find them'],
		['made, its installs not read', { label: 'store-front' }, 'Setup is working on store-front'],
		['no Claude Code', { claude: 'missing' }, 'Get Claude Code ready first, as Setup says below'],
		['Setup looks', { isCrewWorking: true }, 'Setup is on it. This moves on by itself'],
		[
			'Setup asks which',
			{ isCrewAsking: true },
			'Answer Setup below. One repo is enough, a project can hold several',
		],
		[
			'installing',
			{ label: 'store-front', status: status({ state: 'running' }, true) },
			'Setup is installing store-front',
		],
		[
			'failed',
			{
				label: 'store-front',
				status: status({ state: 'failed', issues: [issue('install')] }),
			},
			'store-front did not install. Ask Setup to fix it',
		],
		[
			'failed, Setup at work',
			{
				label: 'store-front',
				status: status({ state: 'failed', issues: [issue('install')] }),
				isCrewWorking: true,
			},
			'store-front did not install. Setup is on it',
		],
	])('the repo: %s → %s', (_, facts, words) =>
		expect(describeStep('repo', { ...START, ...facts })).toBe(words),
	);

	it.each<[string, Partial<SetupFacts>, string]>([
		['not read', { serverCount: null }, 'Setup is looking for one'],
		[
			'none',
			{ serverCount: 0 },
			'None found, which is fine. Continue without one, or tell Setup how it starts',
		],
		['one, stopped', {}, 'Found, not running. Ask Setup to start it, or open it anyway'],
		['starting', { servers: [server('starting')] }, 'It is starting'],
		['died', { servers: [server('died')] }, 'web stopped. Ask Setup to fix it, or open it anyway'],
		[
			'up, Setup talks',
			{ servers: [server('running')], isCrewWorking: true },
			'It runs. Setup is finishing up',
		],
		['asked about', { isCrewAsking: true }, 'store-front needs an answer first'],
	])('the dev server: %s → %s', (_, facts, words) =>
		expect(describeStep('server', { ...INSTALLED, ...facts })).toBe(words),
	);
});

describe('describeBehind', () => {
	it.each<[string, 'repo' | 'server' | 'talk', Partial<SetupFacts>, string[]]>([
		['the repo is next', 'repo', {}, ['Claude Code is ready']],
		[
			'gone on without Claude Code',
			'repo',
			{ claude: 'missing' },
			['Claude Code is not ready yet'],
		],
		[
			'Claude Code not read yet',
			'repo',
			{ claude: 'unknown' },
			['Claude Code, and voice if you want it'],
		],
		['signed in or not, unsaid', 'repo', { claude: 'installed' }, ['Claude Code is installed']],
		['its server is next', 'server', {}, ['Claude Code is ready', 'Added store-front']],
		[
			'ready, its server runs',
			'talk',
			{ servers: [server('running')] },
			['Claude Code is ready', 'Added store-front', 'web is running'],
		],
		[
			'ready, it has no server',
			'talk',
			{ serverCount: 0, isServerSkipped: true },
			['Claude Code is ready', 'Added store-front', 'None, which is fine'],
		],
		[
			'ready, its server gone past',
			'talk',
			{ isServerSkipped: true },
			['Claude Code is ready', 'Added store-front', 'Left for later'],
		],
	])('%s', (_, step, facts, said) =>
		expect(describeBehind(step, { ...INSTALLED, ...facts })).toEqual(said),
	);
});

it('time to talk → its project is ready, to open when they are', () =>
	expect(describeStep('talk', INSTALLED)).toBe('store-front is ready. Open it when you are'));

describe('describeGoOn', () => {
	it('no server → without one; one that is there → open all the same', () => {
		expect(describeGoOn({ ...INSTALLED, serverCount: 0 })).toBe('Continue without one');
		expect(describeGoOn(INSTALLED)).toBe('Open store-front anyway');
	});
});

describe('listNextWords', () => {
	it('ready → opening it, by its name or without; at the dev server → nothing that answers Setup', () => {
		const ready = listNextWords('talk', 'store-front/main');

		expect(ready).toContain('open store-front');
		expect(ready).toContain('open it');
		expect(ready).toContain('open the store-front/main');
		expect(ready).toContain('go to the store-front');
		expect(ready).toContain('take me to store-front');

		const early = listNextWords('server', 'store-front/main');

		expect(early).toContain('continue without one');
		expect(early).toContain('open store-front anyway');
		expect(early).toContain('open it anyway');
		expect(early).not.toContain('continue');
		expect(early).not.toContain('go on');
		expect(early).not.toContain('go to store-front');
	});
});

describe('describeNextAsk', () => {
	it.each([
		['ready → other words may mean it', 'talk', {}, true],
		['ready, Setup at work again → no', 'talk', { isCrewWorking: true }, false],
		['ready, Setup asking → no', 'talk', { isCrewAsking: true }, false],
		['at the dev server → no', 'server', {}, false],
	] as const)('%s', (_, step, facts, isOffered) =>
		expect(describeNextAsk(step, { ...INSTALLED, ...facts }) !== null).toBe(isOffered),
	);
});

describe('findFirstProject', () => {
	const at = (ref: string, given: Partial<ApiWorkstream> = {}) =>
		({ ref, machine: null, isChat: false, isRepoless: false, ...given }) as ApiWorkstream;

	it.each([
		['none', [], undefined],
		['on another machine', [at('vm1:signals/main', { machine: 'vm1' })], undefined],
		[
			'a plain session and a folder before it',
			[
				at('chat/notes', { isChat: true }),
				at('infra/main', { isRepoless: true }),
				at('admin/main'),
			],
			'admin/main',
		],
		['two → the first', [at('store-api/main'), at('admin/main')], 'store-api/main'],
	])('%s', (_, workstreams, ref) => expect(findFirstProject(workstreams)?.ref).toBe(ref as string));
});

describe('countServers', () => {
	const repo = (name: string, count?: number) =>
		({ name, dev_servers: count === undefined ? undefined : Array(count).fill({}) }) as CrewProject;

	it.each([
		['repos not read', null, status(), null],
		['installs not read', [repo('store-front', 1)], null, null],
		['no server recorded', [repo('store-front')], status(), 0],
		['another repo’s are not counted', [repo('store-front', 1), repo('admin', 2)], status(), 1],
	])('%s', (_, repos, from, count) => expect(countServers(repos, from)).toBe(count));
});

it('over → where the wordmark goes: Sessions', () =>
	expect(describeDone('store-front')).toBe(
		'You can now talk to Claude about store-front. Press crew, at the top left, for your sessions.',
	));
