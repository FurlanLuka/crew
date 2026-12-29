// A stand-in crew for the page's tests and the docs screenshots: stateful, in memory, one per test
// run, injected as GatewayOptions.runCrew. Its reads answer in crew's own JSON shapes, taken from the
// Go-written goldens in voiceos/testdata/ (crew's tests write them from the functions the commands
// print), and its mutations change what the next read says. A command it does not model answers
// code 2, "fake crew: unhandled <type>", so a test never passes on a silent default.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CrewFailureReason, SetupReply, RunSetupCommand } from '../../src/crew/api.js';
import type { CrewRunResult } from '../../src/crew/adapter.js';
import { type SetupCommand, parseSetupCommand, traitsOf } from '../../src/crew/commands.js';
import { LOCAL_MACHINE, baseRef, taskNumberOf } from '../../src/shared/machine-ref.js';
import type { TaskInfo } from '../../src/shared/tasks.js';
import type {
	CrewBackup,
	CrewIssue,
	CrewProject,
	CrewProjectStatus,
	CrewSetupStatus,
	CrewWire,
	CrewWorkstream,
} from '../../src/web/crew/types.js';
import { createFakeChangelog, type FakeChangelogs, seedChangelogs } from './fake-changelog.js';

const TESTDATA = join(import.meta.dir, '..', '..', 'testdata');

export const readGolden = <T>(name: string): T =>
	JSON.parse(readFileSync(join(TESTDATA, name), 'utf8')) as T;

const LINES = readGolden<Record<string, string>>('crew-lines.json');

interface FakeWorkspace {
	name: string;
	projects: { name: string; mode: string }[];
	worktrees: string[];
}

interface FakeRun {
	startedAt: number;
	projects: string[];
	// Projects whose install fails in this run.
	failing: string[];
	// The other projects' last results: a re-run of some projects leaves crew's result files for the
	// rest where they are.
	kept: CrewProjectStatus[];
}

interface FakeRepo {
	name: string;
	mode: string;
}

// A workstream (8.0): its own repos, or a folder and none.
interface FakeWorktree {
	// The names it had before.
	was?: string[];
	ref: string;
	repos: FakeRepo[];
	dir?: string;
	title?: string;
	devRunning: boolean;
	sizeBytes: number;
	overrides: Record<string, string>;
	issues: CrewIssue[];
	run: FakeRun | null;
}

interface FakeVoiceMachine {
	id: string;
	host: string;
	name: string;
}

export interface FakeChat {
	id: string;
	dir: string;
	name: string;
	created: string;
}

// crew server phones --json: one row per phone with its own key.
export interface FakePhone {
	id: string;
	name: string;
	created: string;
	device?: string;
	last_seen?: string;
}

// crew server tailscale status --json.
export interface FakeTailscale {
	installed: boolean;
	running: boolean;
	signed_in: boolean;
	user: string;
	host: string;
	https: boolean;
	serving: boolean;
	url: string;
	detail?: string;
}

// The proxy's address for this Mac, as crew's proxy names it on the local network.
const PROXY_ADDRESS = 'voice--os.192.168.1.20.nip.io';

// crew's golden is a Mac already on Tailscale; the fake starts one step earlier, signed in with HTTPS
// still off, so the page's checklist has something to tick. A test sets https or serving itself.
const seedTailscale = (): FakeTailscale => ({
	...readGolden<FakeTailscale>('server-tailscale-status.json'),
	https: false,
	serving: false,
	url: '',
});

export interface FakeMachine {
	projects: CrewProject[];
	workspaces: FakeWorkspace[];
	worktrees: FakeWorktree[];
	checks: Record<string, FakeRun>;
	scan: { name: string; path: string; remote: string }[];
	trashBytes: number;
	// What crew clean --dry-run --json answers: the golden unless a test sets its own rows.
	cleanDryRun: unknown[];
	// crew server machines: the other machines this one's server drives.
	voiceMachines: FakeVoiceMachine[];
	phones: FakePhone[];
	tailscale: FakeTailscale;
	// crew chat: the plain sessions this machine keeps.
	chats: FakeChat[];
	// A project's install steps as crew names them (mise install, npm ci): its setup, or install.
	installSteps: Record<string, string[]>;
	// Where its worktrees' checkouts are, as ls worktrees and show print them.
	worktreesDir: string;
	// crew ls backups, newest first.
	backups: CrewBackup[];
	// Each workstream's tasks, by its ref here: what task add, set, start, stop, close and ls see —
	// the report delivery, a claim by its run, and the open-session mark a close is refused under.
	tasks: Record<string, TaskInfo[]>;
	changelogs: FakeChangelogs;
}

interface MachineFailure {
	reason: CrewFailureReason;
	version?: string;
}

export interface FakeCrewOptions {
	// 'golden': crew's goldens as this Mac's state; 'empty': a first run.
	seed?: 'golden' | 'empty';
	// How long a setup runner takes before its verdict.
	runMs?: number;
	// Other machines, by id: each starts as a copy of the seed.
	remotes?: string[];
	// The clock runners are timed by: a test steps it instead of sleeping.
	now?: () => number;
}

export interface FakeCrew {
	runCrew: RunSetupCommand;
	// A session manager's crew (CrewRunner): its task argv on this machine's fake.
	runTaskArgv: (argv: string[]) => Promise<CrewRunResult>;
	machines: Record<string, FakeMachine>;
	calls: { machine: string; command: SetupCommand }[];
	// What Setup or a terminal changes on this Mac, outside the page's own commands.
	addDevServer: (repo: string, server: { name: string; command: string; port: number }) => void;
	removeRepo: (name: string) => void;
	renameWorkstream: (ref: string, name: string) => void;
	// The next install of these projects fails, with crew's real pnpm error.
	failInstall: (project: string) => void;
	// What `dev logs` answers for a server from now on: its lines, or crew's refusal; null resets.
	setDevLogs: (server: string, answer: string[] | { refuse: string } | null) => void;
	// Reads of this server's log wait until the returned release is called: a slow crew, held.
	holdDevLogs: (server: string) => () => void;
	// Every command of this type waits until the returned release is called: a slow read, held.
	holdCommand: (type: SetupCommand['type']) => () => void;
	// Every command of this type is refused with crew's line, until reset.
	refuseCommand: (type: SetupCommand['type'], line: string) => void;
	// Every command for this machine fails the way the link fails it (out of reach, an older crew),
	// until reset; null puts it back.
	failMachine: (id: string, failure: MachineFailure | null) => void;
	// What a read answers from now on instead of its golden (crew's JSON shape, or one per command):
	// the docs screenshots' own example. Until reset.
	setAnswer: <T extends SetupCommand['type']>(type: T, answer: FakeAnswer<T>) => void;
	reset: (seed?: 'golden' | 'empty') => void;
}

export type FakeAnswer<T extends SetupCommand['type']> =
	unknown | ((command: Extract<SetupCommand, { type: T }>) => unknown);

const INSTALL_ERROR = 'pnpm install:\nERR_PNPM_NO_MATCHING_VERSION';

const seedMachine = (seed: 'golden' | 'empty'): FakeMachine => {
	const scan = readGolden<FakeMachine['scan']>('scan-checkouts.json');

	if (seed === 'empty') {
		return {
			projects: [],
			workspaces: [],
			worktrees: [],
			checks: {},
			scan,
			trashBytes: 0,
			cleanDryRun: readGolden<unknown[]>('clean-dry-run.json'),
			voiceMachines: readGolden<FakeVoiceMachine[]>('server-machines-empty.json'),
			phones: [],
			tailscale: seedTailscale(),
			chats: [],
			installSteps: {},
			tasks: {},
			changelogs: {},
			worktreesDir: '/w',
			backups: [],
		};
	}

	const workspaces = readGolden<(FakeWorkspace & { wires: CrewWire[] })[]>('ls-workspaces.json');
	const worktrees =
		readGolden<{ ref: string; dev_running: boolean; size_bytes?: number; issues?: CrewIssue[] }[]>(
			'ls-worktrees-setup.json',
		);
	const overrides = readGolden<Record<string, string>>('ls-overrides.json');
	// Each workstream's own repos, as crew 8.0 lists them; one the golden leaves out has its
	// project's members.
	const workstreams = readGolden<CrewWorkstream[]>('ls-workstreams.json');

	return {
		projects: readGolden<CrewProject[]>('ls-projects.json'),
		workspaces: workspaces.map(({ name, projects, worktrees: names }) => ({
			name,
			projects,
			worktrees: names,
		})),
		worktrees: worktrees
			.filter((row) => !row.ref.startsWith('check/'))
			.map((row) => ({
				ref: row.ref,
				repos: (
					workstreams.find((stream) => stream.ref === row.ref)?.repos ??
					workspaces.find((workspace) => row.ref.startsWith(`${workspace.name}/`))?.projects ??
					[]
				).map((repo) => ({ ...repo })),
				devRunning: row.dev_running,
				sizeBytes: row.size_bytes ?? 0,
				overrides: row.ref === 'store-front/main' ? { ...overrides } : {},
				issues: row.issues ?? [],
				run: null,
			})),
		// The goldens keep a failed check of store-api (check/store-api): its install failed.
		checks: {
			'store-api': { startedAt: 0, projects: ['store-api'], failing: ['store-api'], kept: [] },
		},
		scan,
		trashBytes: readGolden<{ bytes: number }>('trash.json').bytes,
		cleanDryRun: readGolden<unknown[]>('clean-dry-run.json'),
		voiceMachines: readGolden<FakeVoiceMachine[]>('server-machines.json'),
		phones: readGolden<FakePhone[]>('server-phones.json'),
		tailscale: seedTailscale(),
		chats: readGolden<FakeChat[]>('ls-chats.json'),
		installSteps: {},
		tasks: {},
		changelogs: seedChangelogs(readGolden('changelog-ls.json'), readGolden('changelog-show.json')),
		worktreesDir: '/w',
		backups: readGolden<CrewBackup[]>('ls-backups.json'),
	};
};

const ok = (stdout: unknown, stderr = ''): SetupReply => ({
	kind: 'ran',
	result: { code: 0, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr },
});

const json = (value: unknown, code = 0, stderr = ''): SetupReply => ({
	kind: 'ran',
	result: { code, stdout: JSON.stringify(value), stderr },
});

const refuse = (line: string): SetupReply => ({
	kind: 'ran',
	result: { code: 1, stdout: '', stderr: `Error: ${line}\n` },
});

const findFakeTask = (machine: FakeMachine, ref: string): TaskInfo | undefined => {
	const n = taskNumberOf(ref);

	return machine.tasks[baseRef(ref)]?.find((listed) => listed.n === n);
};

// The task commands a session manager runs as argv (crew task start|stop|set|show), read back into
// the page's commands so the same fake answers them. null: not one of those.
export const readTaskArgv = (
	argv: string[],
): SetupCommand | { type: 'task_show'; ref: string } | null => {
	const [noun, verb, ref, ...rest] = argv.filter((arg) => arg !== '--json');

	if (noun !== 'task' || !ref) {
		return null;
	}

	const flags = new Map(
		rest.map((arg) => {
			const [name = '', ...value] = arg.replace(/^--/, '').split('=');

			return [name, value.length ? value.join('=') : true] as const;
		}),
	);

	const text = (name: string) => {
		const value = flags.get(name);

		return typeof value === 'string' ? value : undefined;
	};

	const number = (name: string) => (text(name) === undefined ? undefined : Number(text(name)));
	const on = (name: string) => (flags.has(name) ? (true as const) : undefined);

	const checked = (command: Record<string, unknown>): SetupCommand | null => {
		const parsed = parseSetupCommand(
			Object.fromEntries(Object.entries(command).filter(([, value]) => value !== undefined)),
		);

		return parsed.ok ? parsed.command : null;
	};

	switch (verb) {
		case 'show':
			return { type: 'task_show', ref };
		case 'start':
			return checked({
				type: 'task_start',
				ref,
				owner: number('owner') ?? 0,
				resume: on('resume'),
			});
		case 'stop':
			return checked({ type: 'task_stop', ref, idle: on('idle'), run: text('run') });
		case 'set':
			return checked({
				type: 'task_set',
				ref,
				attached: number('attached'),
				detached: on('detached'),
				spent_run: number('spent-run'),
				status: text('status'),
				summary: text('summary'),
			});
		case 'close':
			return { type: 'task_close', ref };
		default:
			return null;
	}
};

const said = (line: string): SetupReply => ({
	kind: 'ran',
	result: { code: 0, stdout: '', stderr: `${line}\n` },
});

const STEP_NAMES = (project: CrewProject | undefined, installSteps: Record<string, string[]>) => [
	'checkout',
	...((project && installSteps[project.name]) ?? [project?.setup ?? 'install']),
	...(project?.dev_servers ?? []).map((server) => `smoke ${server.name}`),
];

// What a runner has done by now: every step ok, or the install failed; still running until runMs.
const readRun = (
	run: FakeRun,
	projects: CrewProject[],
	runMs: number,
	now: number,
	installSteps: Record<string, string[]> = {},
): CrewProjectStatus[] =>
	run.projects.map((name) => {
		const project = projects.find((row) => row.name === name);
		const steps = STEP_NAMES(project, installSteps);
		const elapsed = now - run.startedAt;
		const isFailing = run.failing.includes(name);
		const at = new Date(run.startedAt).toISOString();

		if (elapsed < runMs) {
			const done = Math.min(steps.length - 1, Math.floor((elapsed / runMs) * steps.length));

			return {
				project: name,
				state: 'running',
				steps: steps.slice(0, done + 1).map((step, index) => ({
					name: step,
					status: index < done ? 'ok' : 'running',
					started_at: at,
					...(index < done ? { took_ms: 900 } : {}),
				})),
				issues: [],
				at,
			};
		}

		if (isFailing) {
			return {
				project: name,
				state: 'failed',
				steps: [
					{ name: 'checkout', status: 'ok', started_at: at, took_ms: 900 },
					{
						name: steps[1] ?? 'install',
						status: 'failed',
						started_at: at,
						took_ms: 8100,
						detail: 'ERR_PNPM_NO_MATCHING_VERSION',
					},
				],
				issues: [{ stage: 'install', project: name, detail: INSTALL_ERROR }],
				took_ms: 9000,
				at,
			};
		}

		return {
			project: name,
			state: 'ok',
			steps: steps.map((step) => ({ name: step, status: 'ok', started_at: at, took_ms: 1200 })),
			issues: [],
			took_ms: runMs,
			at,
		};
	});

const toStatus = (
	ref: string,
	projects: CrewProjectStatus[],
	now: number,
): { doc: CrewSetupStatus; code: number } => {
	const running = projects.some(
		(project) => project.state === 'running' || project.state === 'starting',
	);
	const issues = projects.flatMap((project) => project.issues);
	const failed = !running && issues.length > 0;

	return {
		doc: {
			ref,
			running,
			failed,
			projects,
			health: issues.length ? { at: new Date(now).toISOString(), issues } : null,
		},
		code: running ? 2 : failed ? 1 : 0,
	};
};

export const createFakeCrew = ({
	seed = 'golden',
	runMs = 1500,
	remotes = [],
	now: clock = Date.now,
}: FakeCrewOptions = {}): FakeCrew => {
	const machines: Record<string, FakeMachine> = {};
	const calls: FakeCrew['calls'] = [];
	const failNext = new Set<string>();
	const devLogs = new Map<string, string[] | { refuse: string }>();
	const heldLogs = new Map<string, PromiseWithResolvers<void>>();
	const heldCommands = new Map<string, PromiseWithResolvers<void>>();
	const refusedCommands = new Map<string, string>();
	const failing = new Map<string, MachineFailure>();
	const answers = new Map<string, unknown>();
	const changelogs = new WeakMap<FakeMachine, ReturnType<typeof createFakeChangelog>>();

	const changelogOf = (machine: FakeMachine): ReturnType<typeof createFakeChangelog> => {
		const held = changelogs.get(machine) ?? createFakeChangelog(machine.changelogs);

		changelogs.set(machine, held);

		return held;
	};

	// Each claim's run id: r1, r2, …
	let runs = 0;

	const reset = (next: 'golden' | 'empty' = seed) => {
		devLogs.clear();

		// A test that failed while holding a read must not leave the next ones waiting on it.
		for (const gate of [...heldLogs.values(), ...heldCommands.values()]) {
			gate.resolve();
		}

		heldLogs.clear();
		heldCommands.clear();
		refusedCommands.clear();
		answers.clear();

		for (const id of [LOCAL_MACHINE, ...remotes]) {
			machines[id] = seedMachine(next);
		}

		failNext.clear();
		failing.clear();
	};

	reset(seed);

	const startRun = (projects: string[]): FakeRun => {
		const failing = projects.filter((project) => failNext.has(project));

		for (const project of failing) {
			failNext.delete(project);
		}

		return { startedAt: clock(), projects, failing, kept: [] };
	};

	// Every project's last result on a worktree: the kept ones, then this run's.
	const readWorktreeRun = (run: FakeRun, machine: FakeMachine, now: number) => [
		...run.kept,
		...readRun(run, machine.projects, runMs, now, machine.installSteps),
	];

	// A runner's verdict lands on the worktree, as crew records health.
	const settle = (machine: FakeMachine, worktree: FakeWorktree, now: number) => {
		if (!worktree.run || now - worktree.run.startedAt < runMs) {
			return;
		}

		const statuses = readWorktreeRun(worktree.run, machine, now);
		worktree.issues = statuses.flatMap((status) => status.issues);
	};

	const run = (machineId: string, command: SetupCommand): SetupReply => {
		const machine = machines[machineId];
		const failure = failing.get(machineId);

		if (!machine) {
			return { kind: 'failed', reason: 'unknown_machine', error: `no machine ${machineId}` };
		}

		// Worded as the link words them (remote/link.ts).
		if (failure) {
			return failure.reason === 'remote_outdated'
				? {
						kind: 'failed',
						reason: failure.reason,
						error: `${machineId} runs an older crew that cannot do this yet — it updates from this Mac`,
						...(failure.version ? { version: failure.version } : {}),
					}
				: { kind: 'failed', reason: failure.reason, error: `${machineId} is out of reach` };
		}

		const now = clock();
		const findProject = (name: string) => machine.projects.find((project) => project.name === name);
		const findWorkspace = (name: string) =>
			machine.workspaces.find((workspace) => workspace.name === name);
		const findWorktree = (ref: string) =>
			machine.worktrees.find((worktree) => worktree.ref === ref);

		for (const worktree of machine.worktrees) {
			settle(machine, worktree, now);
		}

		// A new workstream: the repos it is given, each one runner.
		const addWorktree = (ref: string, workspace: FakeWorkspace, repos: FakeRepo[]) => {
			const worktree: FakeWorktree = {
				ref,
				repos: repos.map((repo) => ({ ...repo })),
				devRunning: false,
				sizeBytes: 104_857_600,
				overrides: {},
				issues: [],
				run: repos.length ? startRun(repos.map((repo) => repo.name)) : null,
			};

			machine.worktrees.push(worktree);
			workspace.worktrees.push(ref.split('/')[1] ?? ref);

			return worktree;
		};

		if (answers.has(command.type)) {
			const answer = answers.get(command.type);

			return json(typeof answer === 'function' ? answer(command) : answer);
		}

		switch (command.type) {
			case 'ls_projects':
				return json(machine.projects);
			case 'ls_worktrees': {
				const rows = machine.worktrees
					.filter(
						(worktree) => !command.workspace || worktree.ref.startsWith(`${command.workspace}/`),
					)
					.map((worktree) => {
						const isInstalling = worktree.run !== null && now - worktree.run.startedAt < runMs;

						return {
							ref: worktree.ref,
							path: `${machine.worktreesDir}/${worktree.ref}`,
							dev_running: worktree.devRunning,
							installing: isInstalling,
							...(command.size ? { size_bytes: worktree.sizeBytes } : {}),
							...(worktree.issues.length
								? {
										health: `${worktree.issues.length} ${worktree.issues.length === 1 ? 'issue' : 'issues'}`,
										issues: worktree.issues,
									}
								: {}),
						};
					});
				const checks = Object.entries(machine.checks).flatMap(([project, check]) => {
					const status = readRun(check, machine.projects, runMs, now, machine.installSteps)[0];

					return status?.state === 'failed'
						? [
								{
									ref: `check/${project}`,
									path: `/w/check/${project}`,
									dev_running: false,
									installing: false,
									health: `install failed: ${project}`,
									issues: status.issues,
								},
							]
						: [];
				});

				return json(command.workspace ? rows : [...rows, ...checks]);
			}
			case 'show': {
				// A ref only its project lists (a pre-8.0 record): its project's members, as crew's load
				// upgrades it.
				const [project = '', name = ''] = command.ref.split('/');
				const workspace = findWorkspace(project);
				const renamed = machine.worktrees.find(
					(each) => each.ref.startsWith(`${project}/`) && each.was?.includes(name),
				);
				const isNow = renamed ? `: it is '${renamed.ref.slice(project.length + 1)}' now` : '';
				const isRemoved = name !== '' && workspace?.worktrees.includes(name) === false;
				const repos =
					findWorktree(command.ref)?.repos ?? (isRemoved ? undefined : workspace?.projects);

				return repos
					? json(
							repos.map((repo) => ({
								name: repo.name,
								path: `${machine.worktreesDir}/${command.ref}/${repo.name}`,
								mode: repo.mode,
							})),
						)
					: refuse(
							isRemoved
								? `project '${project}' has no workstream '${name}'${isNow} (have: ${workspace?.worktrees.join(', ')})`
								: `project '${project}' not found`,
						);
			}
			case 'ls_workstreams': {
				const isInstalling = (worktree: FakeWorktree) =>
					worktree.run !== null && now - worktree.run.startedAt < runMs;
				const rows: CrewWorkstream[] = machine.worktrees.map((worktree) => {
					const [project = '', name = ''] = worktree.ref.split('/');
					const members = worktree.repos.map((repo) => repo.name);

					return {
						ref: worktree.ref,
						project,
						workstream: name,
						...(worktree.title ? { title: worktree.title } : {}),
						path: worktree.dir ?? `${machine.worktreesDir}/${worktree.ref}`,
						repos: worktree.repos.map((repo) => ({ ...repo })),
						dev_running: worktree.devRunning,
						installing: isInstalling(worktree),
						...(worktree.issues.length
							? { health: { at: new Date(now).toISOString(), issues: worktree.issues } }
							: {}),
						wires: machine.projects
							.filter((candidate) => members.includes(candidate.name))
							.flatMap((candidate) =>
								(candidate.bindings ?? []).flatMap((binding) => {
									const to = /\{\{\s*([^}./\s]+)/.exec(binding.value)?.[1];

									return to
										? [{ var: binding.var, from: candidate.name, to, ok: members.includes(to) }]
										: [];
								}),
							),
					};
				});
				// Since 8.0 a plain session is a folder workstream chat/<id>, its name the title.
				const chats: CrewWorkstream[] = machine.chats.map((chat) => ({
					ref: `chat/${chat.id}`,
					project: 'chat',
					workstream: chat.id,
					...(chat.name ? { title: chat.name } : {}),
					path: chat.dir,
					repos: [],
					dev_running: false,
					installing: false,
					wires: [],
				}));

				return json(
					[...rows, ...chats].filter((row) => !command.project || row.project === command.project),
				);
			}
			case 'ls_backups':
				return json(machine.backups);
			case 'rm_workstream_dry_run': {
				const [project = ''] = command.ref.split('/');
				const isLast = (findWorkspace(project)?.worktrees.length ?? 0) <= 1;

				return findWorktree(command.ref)
					? json({ ...readGolden<object>('rm-workstream-dry-run.json'), last: isLast })
					: refuse(`no workstream ${command.ref}`);
			}
			case 'restore_dry_run': {
				const backup = machine.backups.find((row) => row.id === command.backup);

				return backup
					? json({
							...readGolden<object>('restore-dry-run.json'),
							backup: backup.id,
							version: backup.version,
						})
					: refuse(`no backup ${command.backup} (crew ls backups)`);
			}
			case 'ls_overrides':
				return json(findWorktree(command.ref)?.overrides ?? {});
			case 'setup_status': {
				if (command.ref.startsWith('check/')) {
					const check = machine.checks[command.ref.slice('check/'.length)];
					const { doc, code } = toStatus(
						command.ref,
						check ? readRun(check, machine.projects, runMs, now, machine.installSteps) : [],
						now,
					);

					return json(doc, code);
				}

				const worktree = findWorktree(command.ref);
				const { doc, code } = toStatus(
					command.ref,
					worktree?.run ? readWorktreeRun(worktree.run, machine, now) : [],
					now,
				);

				return json(doc, code);
			}
			case 'check_status': {
				const check = machine.checks[command.project];

				if (!check) {
					return json({
						project: command.project,
						state: 'none',
						smoked: false,
						health: null,
						projects: [],
					});
				}

				const [status] = readRun(check, machine.projects, runMs, now, machine.installSteps);
				const state =
					status?.state === 'running'
						? 'running'
						: status?.state === 'failed'
							? 'failed'
							: 'passed';

				return json({
					project: command.project,
					state,
					...(state === 'running'
						? {}
						: { verdict: state, at: new Date(check.startedAt + runMs).toISOString() }),
					smoked: state === 'passed',
					health: status?.issues.length
						? { at: new Date(now).toISOString(), issues: status.issues }
						: null,
					// A failed check's runner result is gone once crew keeps its target; health says why.
					projects: status && state !== 'failed' ? [status] : [],
				});
			}
			case 'setup_logs':
				return command.server
					? json({
							ref: command.ref,
							project: command.project,
							server: command.server,
							lines: [`${command.server} tried by the runner`, `${command.server} listening`],
						})
					: json(readGolden('setup-logs.json'));
			case 'dev_logs': {
				const answer = devLogs.get(command.server);

				if (answer && !Array.isArray(answer)) {
					return refuse(answer.refuse);
				}

				if (answer) {
					return json({ ref: command.ref, server: command.server, lines: answer });
				}

				return json({
					ref: command.ref,
					server: command.server,
					lines: [`$ ${command.server}`, 'listening', 'GET / 200 4 ms'],
				});
			}
			case 'dev_status':
				return json(
					readGolden<{ worktree: string }[]>('dev-status.json').filter(
						(row) => !command.ref || row.worktree === command.ref,
					),
				);
			case 'dev_check':
				return json(readGolden('dev-check.json'));
			case 'env':
				return json(readGolden('env.json'));
			case 'clean_dry_run':
				return json(machine.cleanDryRun);
			case 'trash':
				return json({
					path: '/Users/dev/.crew/trash',
					bytes: machine.trashBytes,
					entries: machine.trashBytes ? 3 : 0,
				});
			case 'config_show':
				return json(readGolden('config-show.json'));
			case 'proxy_status':
				return json(readGolden('proxy-status.json'));
			case 'update_check':
				return json(readGolden('update-check.json'));
			case 'phones_ls':
				return json(machine.phones);
			case 'tailscale_status':
				return json(machine.tailscale);
			case 'migrate':
				return json({ migrated: 0 }, 0, 'Migrated 0 workspaces.\n');
			case 'proxy_trust':
				return json({
					domain: '192.168.1.20.nip.io',
					ca: '/Users/dev/.crew/tls/192.168.1.20.nip.io/ca.pem',
					fingerprint: 'AB:CD:EF:01',
					pem_url: 'http://192.168.1.20/crew-ca.pem',
					https_port: 443,
					server_ip_set: true,
				});
			case 'machines_rm': {
				if (!machine.voiceMachines.some((row) => row.id === command.id)) {
					return refuse(`no machine '${command.id}'`);
				}

				machine.voiceMachines = machine.voiceMachines.filter((row) => row.id !== command.id);

				return json({ removed: command.id });
			}

			case 'add_project': {
				const name =
					command.name ??
					command.url
						?.split('/')
						.at(-1)
						?.replace(/\.git$/, '') ??
					'';

				if (findProject(name)) {
					return refuse(
						LINES.import_collision?.replace('store-api', name) ?? `project '${name}' exists`,
					);
				}

				machine.projects.push({
					name,
					path: command.path ?? `/Users/dev/.crew/projects/${name}`,
					remote:
						command.url ?? machine.scan.find((row) => row.path === command.path)?.remote ?? '',
					...(command.setup ? { setup: command.setup } : {}),
				});

				return said(`Added project ${name}`);
			}
			case 'check_project':
				if (!findProject(command.project)) {
					return refuse(`no project '${command.project}'`);
				}

				machine.checks[command.project] = startRun([command.project]);

				return said(`Checking ${command.project}`);
			case 'add_override': {
				const worktree = findWorktree(command.ref);

				if (worktree) {
					worktree.overrides[command.var] = command.value;
				}

				return said(`Pinned ${command.var} in ${command.ref}`);
			}
			case 'rm_override': {
				const worktree = findWorktree(command.ref);

				if (worktree) {
					delete worktree.overrides[command.var];
				}

				return said(`Removed ${command.var} from ${command.ref}`);
			}
			case 'setup_rerun':
			case 'verify': {
				const worktree = findWorktree(command.ref);

				if (!worktree) {
					return refuse(`no worktree ${command.ref}`);
				}

				const members = worktree.repos.map((repo) => repo.name);
				const projects = command.projects?.length ? command.projects : members;
				const before = worktree.run ? readWorktreeRun(worktree.run, machine, clock()) : [];
				worktree.run = {
					...startRun(projects),
					kept: before.filter((status) => !projects.includes(status.project)),
				};
				worktree.issues = worktree.run.kept.flatMap((status) => status.issues);

				return said(`${command.type === 'verify' ? 'Verifying' : 'Setting up'} ${command.ref}`);
			}
			case 'dev_start':
			case 'dev_restart': {
				const worktree = findWorktree(command.ref);

				if (worktree) {
					worktree.devRunning = true;
				}

				return said(`Started ${command.ref}`);
			}
			case 'dev_stop':
				for (const worktree of machine.worktrees) {
					if (!command.ref || worktree.ref === command.ref) {
						worktree.devRunning = false;
					}
				}

				return said(`Stopped ${command.ref ?? 'every worktree'}`);
			case 'trash_empty':
				machine.trashBytes = 0;

				return json(readGolden('trash-empty.json'));
			case 'clean':
				return json(readGolden('clean-dry-run.json'));
			case 'config_set':
				return said(`Set ${command.key}`);
			case 'keys_set':
				// As crew: Jev's has no check, so it is saved as given.
				return command.value.startsWith('sk-ant-') || command.name !== 'anthropic'
					? json({ ...readGolden<object>('server-keys-set.json'), saved: command.name })
					: {
							kind: 'ran',
							result: {
								code: 1,
								stdout: '',
								stderr: `${LINES.key_rejected?.replace('Soniox', 'Anthropic') ?? 'rejected'}\n`,
							},
						};
			case 'update':
				return json(readGolden('update.json'), 0, 'crew updated to v4.2.0\n');
			case 'server_restart':
			case 'uninstall':
				return { kind: 'started' };
			case 'machines_add': {
				const added = {
					id: command.host.replace(/^.*@/, '').split('.')[0] ?? command.host,
					host: command.host,
					name: command.name ?? command.host,
				};
				machine.voiceMachines.push(added);

				return json(added, 0, `Added ${added.name} (${added.host}).\n`);
			}
			case 'chat_add': {
				// The folder must exist there: a path naming /missing is refused, as crew does.
				if (command.dir?.includes('missing')) {
					return refuse(`Error: no folder ${command.dir} on this machine`);
				}

				const added: FakeChat = {
					id: (0x100000 + machine.chats.length).toString(16).slice(-6),
					dir: command.dir ?? '/Users/dev',
					name: command.name ?? '',
					created: '2026-10-02T15:00:00Z',
				};
				machine.chats.push(added);

				return json(added, 0, `added\tchat/${added.id}\t${added.dir}\n`);
			}
			case 'chat_rm': {
				const id = command.id.replace(/^chat\//, '');
				const removed = machine.chats.find((chat) => chat.id === id);

				if (!removed) {
					return refuse(`Error: no chat ${id} (crew ls chats)`);
				}

				machine.chats = machine.chats.filter((chat) => chat !== removed);

				return json(removed, 0, `removed\tchat/${id}\t(the folder ${removed.dir} is untouched)\n`);
			}
			case 'phones_add': {
				const { serving, host } = machine.tailscale;
				const address = serving ? host : PROXY_ADDRESS;
				const added: FakePhone = {
					id: `p${(0x10000 + machine.phones.length).toString(16).slice(-5)}`,
					name: command.name ?? 'Phone',
					created: '2026-10-26T09:00:00Z',
				};
				machine.phones.push(added);

				return json({
					id: added.id,
					name: added.name,
					link: `https://${address}/phone/KEY${added.id}0f3e9a7c41d2b8e6aa`,
					address,
					via: serving ? 'tailscale' : 'proxy',
				});
			}
			case 'phones_rm': {
				const removed = machine.phones.find((phone) => phone.id === command.id);

				if (!removed) {
					return refuse(`no phone ${command.id} (crew server phones)`);
				}

				machine.phones = machine.phones.filter((phone) => phone !== removed);

				return ok(`removed\t${removed.id}\n`);
			}
			case 'tailscale_serve': {
				const { tailscale } = machine;

				if (!tailscale.https) {
					return refuse('HTTPS is off for your tailnet: turn it on in Tailscale first');
				}

				tailscale.serving = true;
				tailscale.url = `https://${tailscale.host}`;

				return ok(`${tailscale.url}\n`);
			}
			case 'tailscale_off':
				machine.tailscale.serving = false;
				machine.tailscale.url = '';

				return ok('removed\t/Users/dev/.crew/voiceos/tailscale.json\n');
			case 'add_workstream': {
				const [project = '', name = ''] = command.ref.split('/');

				if (!name) {
					return refuse(`'${command.ref}' needs a name: <project>/<name>`);
				}

				if (findWorktree(command.ref)) {
					return refuse(`workstream ${command.ref} exists`);
				}

				const like = command.like ? findWorktree(command.like) : null;

				if (command.like && !like) {
					return refuse(`no workstream ${command.like}`);
				}

				const missing = (command.repos ?? []).find((repo) => !findProject(repo));

				if (missing) {
					return refuse(`no repo '${missing}' (crew ls repos)`);
				}

				const mode = command.direct ? 'direct' : 'worktree';
				const repos: FakeRepo[] = command.dir
					? []
					: (like?.repos ?? (command.repos ?? []).map((repo) => ({ name: repo, mode })));
				let workspace = findWorkspace(project);

				if (!workspace) {
					workspace = { name: project, projects: [], worktrees: [] };
					machine.workspaces.push(workspace);
				}

				for (const repo of repos) {
					if (!workspace.projects.some((member) => member.name === repo.name)) {
						workspace.projects.push({ ...repo });
					}
				}

				const made = addWorktree(command.ref, workspace, repos);
				made.overrides = { ...(like?.overrides ?? {}) };

				if (command.dir) {
					made.dir = command.dir;
				}

				if (command.title) {
					made.title = command.title;
				}

				return said(`Created ${command.ref}`);
			}
			case 'rm_workstream': {
				const [project = '', name] = command.ref.split('/');
				const workspace = findWorkspace(project);

				if (!findWorktree(command.ref)) {
					return refuse(`no workstream ${command.ref}`);
				}

				machine.worktrees = machine.worktrees.filter((worktree) => worktree.ref !== command.ref);

				if (workspace) {
					workspace.worktrees = workspace.worktrees.filter((other) => other !== name);

					// A project exists while it has a workstream.
					if (workspace.worktrees.length === 0) {
						machine.workspaces = machine.workspaces.filter((other) => other !== workspace);
					}
				}

				machine.trashBytes += 524_288_000;

				return said(`Removed workstream ${command.ref}`);
			}
			case 'add_repo': {
				const worktree = findWorktree(command.ref);

				if (!worktree) {
					return refuse(`no workstream ${command.ref}`);
				}

				const missing = command.repos.find((repo) => !findProject(repo));

				if (missing) {
					return refuse(`no repo '${missing}' (crew ls repos)`);
				}

				const held = command.repos.find((repo) =>
					worktree.repos.some((member) => member.name === repo),
				);

				if (held) {
					return refuse(`${held} is already in ${command.ref}`);
				}

				const mode = command.direct ? 'direct' : 'worktree';
				worktree.repos.push(...command.repos.map((repo) => ({ name: repo, mode })));
				const before = worktree.run ? readWorktreeRun(worktree.run, machine, now) : [];
				worktree.run = { ...startRun(command.repos), kept: before };

				return said(`Added ${command.repos.join(', ')} to ${command.ref}`);
			}
			case 'backup': {
				const taken = readGolden<CrewBackup>('backup.json');
				const at = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
				const backup: CrewBackup = {
					...taken,
					id: `${at.slice(0, 10).replaceAll('-', '')}-${at.slice(11, 19).replaceAll(':', '')}-${taken.version}`,
					at,
				};
				machine.backups = [backup, ...machine.backups.filter((row) => row.id !== backup.id)];

				return json(backup);
			}
			case 'restore':
				return machine.backups.some((row) => row.id === command.backup)
					? said(`Restoring ${command.backup} in the background (tmux session crew-restore).`)
					: refuse(`no backup ${command.backup} (crew ls backups)`);
			// A report's delivery (state/tasks.ts deliverReports): crew's AddTask returns the report of
			// the same closing instead of adding a second, so a retry is safe.
			case 'task_add': {
				const tasks = machine.tasks[command.ref] ?? [];
				const existing = command.about
					? tasks.find(
							(task) =>
								task.about === command.about &&
								command.about_closed !== undefined &&
								task.closed === command.about_closed,
						)
					: undefined;
				const at = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
				const added: TaskInfo = existing ?? {
					n: tasks.reduce((last, task) => Math.max(last, task.n), 0) + 1,
					id: `t${tasks.length + 1}`,
					title: command.title,
					...(command.body ? { body: command.body } : {}),
					status: command.done ? 'done' : 'not_started',
					...(command.summary ? { summary: command.summary } : {}),
					budget: { spent: 0 },
					rounds: { count: 0 },
					...(command.about ? { about: command.about } : {}),
					created: at,
					updated: at,
					// Kept as the closing it reports, the way crew's FindReport matches it.
					...(command.done ? { closed: command.about_closed ?? at } : {}),
				};

				if (!existing) {
					machine.tasks[command.ref] = [...tasks, added];
				}

				return {
					kind: 'ran',
					result: {
						code: 0,
						stdout: `${command.ref}#${added.n}\t${added.status}\t${added.title}\n`,
						stderr: '',
					},
				};
			}
			case 'task_set': {
				const task = findFakeTask(machine, command.ref);

				if (!task) {
					return refuse(`no task ${command.ref}`);
				}

				if (command.reported && task.report) {
					task.report = { ...task.report, pending: false };
				}

				if (command.attached) {
					task.attached = command.attached;
				}

				if (command.detached) {
					delete task.attached;
				}

				return said(`Updated ${command.ref}`);
			}
			// A claim: refused while another owner's run holds it; a fresh start counts a round, a
			// --resume after an idle release does not.
			case 'task_start': {
				const task = findFakeTask(machine, command.ref);

				if (!task) {
					return refuse(`no task ${command.ref}`);
				}

				if (task.run && task.run.owner !== command.owner) {
					return refuse(`task ${task.n} is already running (process ${task.run.owner})`);
				}

				runs++;
				task.run = { id: `r${runs}`, owner: command.owner, started: new Date(now).toISOString() };
				task.status = 'working';
				task.rounds = { ...task.rounds, count: task.rounds.count + (command.resume ? 0 : 1) };

				return json(task);
			}
			// --run releases only that claim: another run's is left, and crew says so.
			case 'task_stop': {
				const task = findFakeTask(machine, command.ref);

				if (!task) {
					return refuse(`no task ${command.ref}`);
				}

				if (command.run && task.run?.id !== command.run) {
					return said(`${command.ref}: not released, another run holds it`);
				}

				delete task.run;

				return said(`Stopped ${command.ref}`);
			}
			case 'task_close': {
				const task = findFakeTask(machine, command.ref);

				if (!task) {
					return refuse(`no task ${command.ref}`);
				}

				if (task.attached) {
					return refuse(`${command.ref} has a session open in Chat — stop it there first`);
				}

				task.closed = new Date(now).toISOString();

				return json(task);
			}
			case 'changelog_ls':
			case 'changelog_show':
			case 'changelog_search':
			case 'changelog_add':
			case 'changelog_rename':
			case 'changelog_join':
			case 'changelog_split':
			case 'changelog_unlink':
			case 'changelog_done':
			case 'changelog_continue':
			case 'changelog_undo':
			case 'changelog_rm':
			case 'changelog_backfill':
			case 'changelog_backfill_stop': {
				const answer = changelogOf(machine)(command);

				return 'refuse' in answer
					? refuse(answer.refuse)
					: 'json' in answer
						? json(answer.json)
						: ok(answer.line);
			}

			// No TS reader: the page shows crew's own words.
			case 'fix':
			// The rest of tasks and tools are the server's own: its tests stub crew for them.
			case 'task_hand':
			case 'task_reopen':
			case 'tool_add':
			case 'tool_set':
			case 'tool_rm':
				return {
					kind: 'ran',
					result: { code: 2, stdout: '', stderr: `fake crew: unhandled ${command.type}\n` },
				};

			default: {
				const unreachable: never = command;

				return {
					kind: 'ran',
					result: { code: 2, stdout: '', stderr: `fake crew: unhandled ${String(unreachable)}\n` },
				};
			}
		}
	};

	// Without --json crew narrates on stdout: a command that runs without it says its line there.
	const asCrewPrints = (command: SetupCommand, reply: SetupReply): SetupReply =>
		reply.kind === 'ran' &&
		reply.result.code === 0 &&
		!traitsOf(command).json &&
		reply.result.stdout === ''
			? { kind: 'ran', result: { ...reply.result, stdout: reply.result.stderr, stderr: '' } }
			: reply;

	const runCrew: RunSetupCommand = async (machine, command) => {
		calls.push({ machine, command });

		if (command.type === 'dev_logs') {
			await heldLogs.get(command.server)?.promise;
		}

		await heldCommands.get(command.type)?.promise;

		const refusal = refusedCommands.get(command.type);

		return refusal ? refuse(refusal) : asCrewPrints(command, run(machine, command));
	};

	const local = () => machines[LOCAL_MACHINE] as FakeMachine;

	const addDevServer: FakeCrew['addDevServer'] = (repo, server) => {
		const project = local().projects.find((row) => row.name === repo);

		if (!project) {
			throw new Error(`fake crew: no repo ${repo}`);
		}

		project.dev_servers = [...(project.dev_servers ?? []), server];
	};

	const removeRepo: FakeCrew['removeRepo'] = (name) => {
		const machine = local();

		if (!machine.projects.some((project) => project.name === name)) {
			throw new Error(`fake crew: no repo ${name}`);
		}

		machine.projects = machine.projects.filter((project) => project.name !== name);
	};

	const renameWorkstream: FakeCrew['renameWorkstream'] = (ref, name) => {
		const machine = local();
		const [project = '', before = ''] = ref.split('/');
		const worktree = machine.worktrees.find((row) => row.ref === ref);
		const workspace = machine.workspaces.find((row) => row.name === project);

		if (!worktree || !workspace) {
			throw new Error(`fake crew: no workstream ${ref}`);
		}

		// crew refuses it while they run: a test that skips the stop would prove a state crew never has.
		if (worktree.devRunning) {
			throw new Error(`fake crew: ${ref} has running dev servers`);
		}

		worktree.was = [...(worktree.was ?? []), before];
		worktree.ref = `${project}/${name}`;
		workspace.worktrees = workspace.worktrees.map((other) => (other === before ? name : other));
	};

	const runTaskArgv = async (argv: string[]): Promise<CrewRunResult> => {
		const command = readTaskArgv(argv);
		const machine = local();

		if (!command) {
			return { code: 2, stdout: '', stderr: `fake crew: unhandled ${argv.join(' ')}\n` };
		}

		if (command.type === 'task_show') {
			const task = findFakeTask(machine, command.ref);

			return task
				? { code: 0, stdout: JSON.stringify(task), stderr: '' }
				: { code: 1, stdout: '', stderr: `Error: no task ${command.ref}\n` };
		}

		const reply = await runCrew(LOCAL_MACHINE, command);

		return reply.kind === 'ran'
			? reply.result
			: { code: 1, stdout: '', stderr: reply.kind === 'failed' ? reply.error : '' };
	};

	return {
		runCrew,
		runTaskArgv,
		machines,
		calls,
		addDevServer,
		removeRepo,
		renameWorkstream,
		failInstall: (project) => failNext.add(project),
		holdDevLogs: (server) => {
			const gate = Promise.withResolvers<void>();
			heldLogs.set(server, gate);

			return () => {
				heldLogs.delete(server);
				gate.resolve();
			};
		},
		refuseCommand: (type, line) => {
			refusedCommands.set(type, line);
		},
		holdCommand: (type) => {
			const gate = Promise.withResolvers<void>();
			heldCommands.set(type, gate);

			return () => {
				heldCommands.delete(type);
				gate.resolve();
			};
		},
		setDevLogs: (server, answer) => {
			if (answer) {
				devLogs.set(server, answer);
			} else {
				devLogs.delete(server);
			}
		},
		failMachine: (id, failure) => {
			if (failure) {
				failing.set(id, failure);
			} else {
				failing.delete(id);
			}
		},
		setAnswer: (type, answer) => {
			answers.set(type, answer);
		},
		reset,
	};
};
