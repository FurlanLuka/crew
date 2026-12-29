import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	COMMAND_TRAITS,
	SetupCommandSchema,
	parseSetupCommand,
	toCrewArgv,
	toCrewStdin,
	type SetupCommand,
	type SetupCommandType,
} from './commands.js';
import { JSON_EVIDENCE } from '../../test/support/json-evidence.js';
import { TASK_LIMITS } from '../shared/tasks.js';

// One sample per variant: the Record makes a new variant without a sample a type error, and the
// shared fixture (walked through crew's help tree by a Go test) is written from it.
const SAMPLES: { [T in SetupCommandType]: Extract<SetupCommand, { type: T }> } = {
	ls_projects: { type: 'ls_projects' },
	ls_worktrees: { type: 'ls_worktrees', workspace: 'store-front', size: true },
	ls_overrides: { type: 'ls_overrides', ref: 'store-front/main' },
	show: { type: 'show', ref: 'store-front/main' },
	setup_status: { type: 'setup_status', ref: 'store-front/wrk1' },
	setup_logs: { type: 'setup_logs', ref: 'store-front/wrk1', project: 'store-api', lines: 200 },
	check_status: { type: 'check_status', project: 'store-api' },
	dev_status: { type: 'dev_status', ref: 'store-front/main' },
	dev_check: { type: 'dev_check', ref: 'store-front/main' },
	dev_logs: { type: 'dev_logs', ref: 'store-front/main', server: 'web', lines: 100 },
	env: { type: 'env', ref: 'store-front/main', project: 'store-front', server: 'web' },
	fix: { type: 'fix', ref: 'store-front/main' },
	clean_dry_run: { type: 'clean_dry_run' },
	trash: { type: 'trash' },
	config_show: { type: 'config_show' },
	proxy_status: { type: 'proxy_status' },
	update_check: { type: 'update_check' },
	add_project: {
		type: 'add_project',
		name: 'store-api',
		url: 'git@github.com:acme/store-api.git',
		setup: 'pnpm install',
		env_cmd: 'make env',
	},
	check_project: { type: 'check_project', project: 'store-api', pull: true, no_smoke: true },
	add_override: { type: 'add_override', ref: 'store-front/main', var: 'API_URL', value: 'x' },
	rm_override: { type: 'rm_override', ref: 'store-front/main', var: 'API_URL' },
	setup_rerun: {
		type: 'setup_rerun',
		ref: 'store-front/wrk1',
		projects: ['store-api'],
		no_smoke: true,
	},
	verify: { type: 'verify', ref: 'store-front/main', projects: ['store-front'] },
	dev_start: { type: 'dev_start', ref: 'store-front/main', proxy: true },
	dev_stop: { type: 'dev_stop', ref: 'store-front/main' },
	dev_restart: { type: 'dev_restart', ref: 'store-front/main' },
	clean: { type: 'clean', confirm: true },
	trash_empty: { type: 'trash_empty', confirm: true },
	config_set: { type: 'config_set', key: 'server_ip', value: '192.168.1.20' },
	proxy_trust: { type: 'proxy_trust' },
	migrate: { type: 'migrate', confirm: true },
	update: { type: 'update' },
	server_restart: { type: 'server_restart' },
	uninstall: { type: 'uninstall', mode: 'purge', confirm: true },
	machines_add: { type: 'machines_add', host: 'build-box', name: 'Build box' },
	machines_rm: { type: 'machines_rm', id: 'vm1', confirm: true },
	keys_set: { type: 'keys_set', name: 'soniox', value: 'sk-test' },
	chat_add: { type: 'chat_add', dir: '~/notes', name: 'Weekly notes' },
	chat_rm: { type: 'chat_rm', id: 'chat/3fa9c1' },
	phones_ls: { type: 'phones_ls' },
	phones_add: { type: 'phones_add', name: 'iPhone' },
	phones_rm: { type: 'phones_rm', id: 'p1a2b3' },
	tailscale_status: { type: 'tailscale_status' },
	tailscale_serve: { type: 'tailscale_serve' },
	tailscale_off: { type: 'tailscale_off' },

	ls_workstreams: { type: 'ls_workstreams', project: 'store-front' },
	add_workstream: {
		type: 'add_workstream',
		ref: 'store-front/latency',
		repos: ['store-front', 'store-api'],
		pull: true,
		no_install: true,
	},
	rm_workstream_dry_run: { type: 'rm_workstream_dry_run', ref: 'store-front/wrk1' },
	rm_workstream: { type: 'rm_workstream', ref: 'store-front/wrk1', confirm: true },
	add_repo: { type: 'add_repo', ref: 'store-front/main', repos: ['signals'], direct: true },
	ls_backups: { type: 'ls_backups' },
	backup: { type: 'backup' },
	restore_dry_run: { type: 'restore_dry_run', backup: '20261201-093000-7.0.6' },
	restore: { type: 'restore', backup: '20261201-093000-7.0.6', confirm: true },

	task_add: {
		type: 'task_add',
		ref: 'store-front/main',
		title: 'Fix the cart total',
		body: 'The total ignores the discount.',
		from: 'vm1:checkout-api/main',
		fork_main: true,
	},
	task_set: {
		type: 'task_set',
		ref: 'store-front/main#3',
		status: 'waiting',
		summary: 'PR open, CI running',
		facts: [{ label: 'PR', value: '#412' }],
		spent_run: 0.4,
	},
	task_start: { type: 'task_start', ref: 'store-front/main#3', owner: 4242, session: '4f1c' },
	task_stop: { type: 'task_stop', ref: 'store-front/main#3' },
	task_hand: { type: 'task_hand', ref: 'store-front/main#3' },
	task_close: { type: 'task_close', ref: 'store-front/main#3' },
	task_reopen: { type: 'task_reopen', ref: 'store-front/main#3' },
	tool_add: { type: 'tool_add', name: 'Review PR', prompt: 'Review the open PR.' },
	tool_set: { type: 'tool_set', id: '0a1b2c', name: 'Review', prompt: 'Review it.', last: 'task' },
	tool_rm: { type: 'tool_rm', id: '0a1b2c' },
	changelog_ls: { type: 'changelog_ls', key: 'store-front/main' },
	changelog_show: { type: 'changelog_show', key: 'store-front/main', n: 3 },
	changelog_search: {
		type: 'changelog_search',
		words: 'phone alerts',
		ref: 'store-front/main',
		scope: 'project',
	},
	changelog_add: { type: 'changelog_add', ref: 'store-front/main', title: 'Phone alerts' },
	changelog_rename: {
		type: 'changelog_rename',
		ref: 'store-front/main',
		n: 3,
		title: 'Phone alerts',
	},
	changelog_join: { type: 'changelog_join', ref: 'store-front/main', n: 5, into: 3 },
	changelog_split: { type: 'changelog_split', ref: 'store-front/main', n: 3, item: 41 },
	changelog_unlink: { type: 'changelog_unlink', ref: 'store-front/main', n: 3 },
	changelog_done: { type: 'changelog_done', ref: 'store-front/main', n: 3 },
	changelog_continue: { type: 'changelog_continue', ref: 'store-front/main', n: 3 },
	changelog_undo: { type: 'changelog_undo', ref: 'store-front/main', change: 12 },
	changelog_rm: { type: 'changelog_rm', ref: 'store-front/main', n: 4, confirm: true },
	changelog_backfill: { type: 'changelog_backfill', ref: 'store-front/main', since: '30d' },
	changelog_backfill_stop: { type: 'changelog_backfill_stop', ref: 'store-front/main' },
};

// The other shape of a variant whose flags are optional: crew's help tree must know it too.
const SECOND_SAMPLES: SetupCommand[] = [
	{ type: 'chat_add' },
	{ type: 'changelog_backfill', ref: 'store-front/main', dry_run: true },
	{ type: 'changelog_done', ref: 'store-front/main', n: 5, unfinished: true },
	{ type: 'phones_add' },
	{ type: 'uninstall', mode: 'keep', confirm: true },
	{ type: 'env', ref: 'store-front/main', project: 'store-front' },
	{ type: 'setup_logs', ref: 'store-front/wrk1', project: 'store-api', server: 'api', lines: 200 },
	{ type: 'add_workstream', ref: 'store-front/wrk2', like: 'store-front/main', no_smoke: true },
	{ type: 'add_workstream', ref: 'notes/research', dir: '/Users/dev/notes', title: 'Research' },
	{ type: 'ls_workstreams' },
	{
		type: 'task_add',
		ref: 'checkout-api/main',
		title: 'vm1:store-front/main#4: Check the logs',
		about: 'vm1:store-front/main#4',
		about_closed: '2026-10-02T11:30:00Z',
		summary: 'no errors since the deploy',
		facts: [{ label: 'PR', value: '#9' }],
		done: true,
	},
	{ type: 'task_set', ref: 'store-front/main#3', reported: true },
	{ type: 'task_stop', ref: 'store-front/main#3', idle: true },
	{ type: 'task_stop', ref: 'store-front/main#3', idle: true, run: 'r7f2' },
	{ type: 'task_start', ref: 'store-front/main#3', owner: 4242, resume: true },
	{ type: 'task_set', ref: 'store-front/main#3', attached: 4242 },
	{ type: 'task_set', ref: 'store-front/main#3', detached: true },
	{ type: 'tool_set', id: 'Logs', last: 'main' },
];

const FIXTURE = join(import.meta.dir, '..', '..', 'test', 'fixtures', 'shared', 'setup-argv.json');
const TESTDATA = join(import.meta.dir, '..', '..', 'testdata');

const rows = [...Object.values(SAMPLES), ...SECOND_SAMPLES].map((command) => ({
	type: command.type,
	argv: toCrewArgv(command),
}));

describe('toCrewArgv', () => {
	it('every variant has a sample and the schema accepts it', () => {
		const types = SetupCommandSchema.options.map((option) => option.shape.type.value);

		expect(Object.keys(SAMPLES).sort()).toEqual([...types].sort());
		expect(Object.keys(COMMAND_TRAITS).sort()).toEqual([...types].sort());

		for (const sample of [...Object.values(SAMPLES), ...SECOND_SAMPLES]) {
			expect(parseSetupCommand(sample)).toEqual({ ok: true, command: sample });
		}
	});

	it('samples → the shared argv fixture crew walks through its help tree', () => {
		if (process.env.UPDATE_FIXTURES) {
			writeFileSync(FIXTURE, `${JSON.stringify(rows, null, '\t')}\n`);
		}

		expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(rows);
	});

	it.each([
		[{ type: 'ls_projects' }, ['ls', 'projects', '--json']],
		[{ type: 'ls_worktrees' }, ['ls', 'worktrees', '--json']],
		[{ type: 'dev_stop' }, ['dev', 'stop']],
		[
			{ type: 'add_project', url: 'https://github.com/acme/store-api' },
			['add', 'project', 'https://github.com/acme/store-api'],
		],
		[
			{ type: 'add_project', name: 'store-api', path: '~/code/store-api' },
			['add', 'project', 'store-api', '--path=~/code/store-api'],
		],
		[{ type: 'uninstall', mode: 'keep', confirm: true }, ['uninstall', '--yes']],
		[
			{ type: 'add_override', ref: 'a/b', var: 'K', value: 'x=y' },
			['add', 'override', 'a/b', 'K=x=y'],
		],
		[{ type: 'add_project', name: 'p', setup: '' }, ['add', 'project', 'p', '--setup=']],
		[{ type: 'config_set', key: 'domain', value: '' }, ['config', 'set', 'domain', '']],
	] as [SetupCommand, string[]][])('%j → %j', (command, argv) => {
		expect(toCrewArgv(command)).toEqual(argv);
	});
});

describe('--json only where crew prints a document', () => {
	const types = Object.keys(COMMAND_TRAITS) as SetupCommandType[];

	it('every variant that appends --json has a golden or a live run; none without', () => {
		expect(
			types.filter((type) => COMMAND_TRAITS[type].json !== (JSON_EVIDENCE[type] !== null)),
		).toEqual([]);
	});

	it.each(
		types.flatMap((type) => {
			const evidence = JSON_EVIDENCE[type];

			return evidence && evidence !== 'live' ? [[type, evidence.golden]] : [];
		}),
	)('%s → its golden %s parses', (_, golden) => {
		const file = join(TESTDATA, golden);

		expect(existsSync(file)).toBe(true);
		expect(() => JSON.parse(readFileSync(file, 'utf8')) as unknown).not.toThrow();
	});
});

describe('toCrewStdin', () => {
	it('keys and long text go on stdin, never in argv', () => {
		expect(toCrewStdin(SAMPLES.keys_set)).toBe('sk-test');
		expect(toCrewArgv(SAMPLES.keys_set).join(' ')).not.toContain('sk-test');
		expect(toCrewStdin(SAMPLES.task_add)).toBe('The total ignores the discount.');
		expect(toCrewArgv(SAMPLES.task_add).join(' ')).not.toContain('discount');
		expect(toCrewStdin(SAMPLES.ls_projects)).toBeUndefined();
	});
});

describe('parseSetupCommand', () => {
	const refused = (input: unknown) => {
		const parsed = parseSetupCommand(input);

		return parsed.ok ? null : parsed.error;
	};

	it.each([
		['unknown type', { type: 'rm_everything' }],
		['extra field', { type: 'ls_projects', args: ['--purge'] }],
		['flag as a positional', { type: 'show', ref: '--help' }],
		['second line', { type: 'show', ref: 'a/b\nrm' }],
		['removal without confirm', { type: 'rm_workstream', ref: 'store-front/wrk1' }],
		['confirm false', { type: 'clean', confirm: false }],
		['url and path', { type: 'add_project', name: 'p', url: 'https://x/p', path: '/p' }],
		['neither name nor url', { type: 'add_project', path: '/p' }],
		['not an object', 'ls projects'],
		['flag value with a newline', { type: 'config_set', key: 'domain', value: 'a\nb' }],
		['config value that is a flag', { type: 'config_set', key: 'domain', value: '--help' }],
		[
			'attached and detached at once',
			{ type: 'task_set', ref: 'a/b#1', attached: 42, detached: true },
		],
	])('%s → refused', (_, input) => {
		expect(refused(input)).not.toBeNull();
	});

	it('a key: 4000 characters, no more', () => {
		const key = (length: number) => ({
			type: 'keys_set',
			name: 'soniox',
			value: 'x'.repeat(length),
		});

		expect(refused(key(4000))).toBeNull();
		expect(refused(key(4001))).not.toBeNull();
	});

	describe("a task's text: crew's own limits (the shared fixture), no more and no less", () => {
		const { note: _note, ...LIMITS } = JSON.parse(
			readFileSync(
				join(import.meta.dir, '..', '..', 'test', 'fixtures', 'shared', 'task-limits.json'),
				'utf8',
			),
		) as { note: string } & Record<keyof typeof TASK_LIMITS, number>;
		const REF = 'store-front/main';
		const text = (length: number) => 'x'.repeat(length);
		const facts = (count: number, label = 'PR', value = '#1') =>
			Array.from({ length: count }, () => ({ label, value }));
		const withField = (field: Record<string, unknown>) => ({
			type: 'task_add',
			ref: REF,
			title: 'Fix it',
			...field,
		});

		it.each([
			['title', { title: text(LIMITS.title) }, { title: text(LIMITS.title + 1) }],
			['summary', { summary: text(LIMITS.summary) }, { summary: text(LIMITS.summary + 1) }],
			['body', { body: text(LIMITS.body) }, { body: text(LIMITS.body + 1) }],
			['facts', { facts: facts(LIMITS.facts) }, { facts: facts(LIMITS.facts + 1) }],
			[
				'a fact label',
				{ facts: facts(1, text(LIMITS.factLabel)) },
				{ facts: facts(1, text(LIMITS.factLabel + 1)) },
			],
			[
				'a fact value',
				{ facts: facts(1, 'PR', text(LIMITS.factValue)) },
				{ facts: facts(1, 'PR', text(LIMITS.factValue + 1)) },
			],
		])('%s at the limit → accepted; one over → refused', (_, atLimit, over) => {
			expect(refused(withField(atLimit))).toBeNull();
			expect(refused(withField(over))).not.toBeNull();
		});

		it("a tool's name is a button label (toolName); its prompt a task's body, since a tool runs as a task", () => {
			const at = { name: text(LIMITS.toolName), prompt: text(LIMITS.body) };

			expect(refused({ type: 'tool_add', ...at })).toBeNull();
			expect(refused({ type: 'tool_set', id: 'a1', ...at })).toBeNull();
			expect(refused({ type: 'tool_add', ...at, name: text(LIMITS.toolName + 1) })).not.toBeNull();
			expect(refused({ type: 'tool_add', ...at, prompt: text(LIMITS.body + 1) })).not.toBeNull();
			expect(
				refused({ type: 'tool_set', id: 'a1', name: text(LIMITS.toolName + 1) }),
			).not.toBeNull();
			expect(refused({ type: 'tool_set', id: 'a1', prompt: text(LIMITS.body + 1) })).not.toBeNull();
		});

		it('the limits are the ones the server reads for what crosses machines', () => {
			expect<Record<string, number>>(TASK_LIMITS).toEqual(LIMITS);
		});
	});

	it('names the fields, never the values', () => {
		const error = refused({ type: 'keys_set', name: 'anthropic', value: '', extra: 'sk-secret' });

		expect(error).not.toContain('sk-secret');
		expect(error).toContain('value');
	});

	it('local-only: whatever stops, replaces or re-keys the machine answering', () => {
		const localOnly = Object.entries(COMMAND_TRAITS)
			.filter(([, traits]) => traits.localOnly)
			.map(([type]) => type)
			.sort();

		expect(localOnly).toEqual(
			[
				'keys_set',
				'machines_add',
				'machines_rm',
				'phones_add',
				'phones_ls',
				'phones_rm',
				'restore',
				'restore_dry_run',
				'server_restart',
				'uninstall',
				'tailscale_off',
				'tailscale_serve',
				'tailscale_status',
				'update',
			].sort(),
		);
	});
});
