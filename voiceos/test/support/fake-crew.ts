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
	status?: string;
	detail?: string;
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
	scan: { name: string; path: string; remote: string; known: boolean }[];
	trashBytes: number;
	// What crew clean --dry-run --json answers: the golden unless a test sets its own rows.
	cleanDryRun: unknown[];
	// crew server machines: the other machines this one's server drives.
	voiceMachines: FakeVoiceMachine[];
	isDiscordSetUp: boolean;
	phones: FakePhone[];
	tailscale: FakeTailscale;
	// crew chat: the plain sessions this machine keeps.
	chats: FakeChat[];
	// Workspaces from before crew 2.0, which crew migrate moves.
	flatWorkspaces: string[];
	// A project's install steps as crew names them (mise install, npm ci): its setup, or install.
	installSteps: Record<string, string[]>;
	// Where its worktrees' checkouts are, as ls worktrees and show print them.
	worktreesDir: string;
	// crew ls backups, newest first.
	backups: CrewBackup[];
	// Each workstream's tasks, by its ref here: what task add, set, start, stop, close and ls see —
	// the report delivery, a claim by its run, and the open-session mark a close is refused under.
	tasks: Record<string, TaskInfo[]>;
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
			scan: scan.map((row) => ({ ...row, known: false })),
			trashBytes: 0,
			cleanDryRun: readGolden<unknown[]>('clean-dry-run.json'),
			voiceMachines: readGolden<FakeVoiceMachine[]>('server-machines-empty.json'),
			isDiscordSetUp: readGolden<{ set_up: boolean }>('server-discord-off.json').set_up,
			phones: [],
			tailscale: seedTailscale(),
			chats: [],
			flatWorkspaces: [],
			installSteps: {},
			tasks: {},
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
		isDiscordSetUp: readGolden<{ set_up: boolean }>('server-discord-status.json').set_up,
		phones: readGolden<FakePhone[]>('server-phones.json'),
		tailscale: seedTailscale(),
		chats: readGolden<FakeChat[]>('ls-chats.json'),
		flatWorkspaces: [],
		installSteps: {},
		tasks: {},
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

// crew export's file (transfer.Bundle, version 2): projects by their remote, path left behind, and
// workspace membership. Never worktrees, ports or worktree values.
interface FakeBundle {
	version: number;
	projects: (Omit<CrewProject, 'path' | 'remote'> & { remote?: string })[];
	workspaces: { name: string; projects: { name: string; mode: string }[] }[];
}

interface PlanRow {
	kind: 'project' | 'workspace';
	name: string;
	status: string;
	detail?: string;
}

const clonePath = (name: string): string => `/Users/dev/.crew/projects/${name}`;

const plural = (count: number, noun: string): string =>
	count === 1 ? `1 ${noun}` : `${count} ${noun}s`;

// crew reads the bundle from stdin; one it cannot read is refused the way readBundle words it.
const readBundle = (text: string): FakeBundle | null => {
	try {
		const bundle = JSON.parse(text) as FakeBundle;

		return bundle.version === 2 && Array.isArray(bundle.projects) ? bundle : null;
	} catch {
		return null;
	}
};

const BAD_BUNDLE = 'stdin is not a crew export (version 2)';

// crew's RepoKey, enough for the fixtures: transport, user@, .git and a trailing / dropped, the
// scp form folded, the host lower-cased.
const repoKey = (remote: string): string => {
	const key = remote
		.trim()
		.replace(/^[a-z+]+:\/\//, '')
		.replace(/^[^@/]+@/, '')
		.replace(/^([^/:]+):/, '$1/')
		.replace(/\/+$/, '')
		.replace(/\.git$/, '');
	const slash = key.indexOf('/');

	// Only the host is case-blind.
	return slash < 0 ? key.toLowerCase() : key.slice(0, slash).toLowerCase() + key.slice(slash);
};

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

		// A new workstream: the repos it is given (its project's members by default), each one runner.
		const addWorktree = (
			ref: string,
			workspace: FakeWorkspace,
			repos: FakeRepo[] = workspace.projects,
		) => {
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

		// transfer.PlanRows over this machine: a project here by name is kept (same remote) or another
		// repo; a new one clones into crew's projects folder unless that is taken or it has no remote.
		// crew add project --scan's known: the pool has that path, or that repo.
		const isKnown = (checkout: FakeMachine['scan'][number]): boolean =>
			checkout.known ||
			machine.projects.some(
				(project) =>
					project.path === checkout.path ||
					(project.remote !== '' && repoKey(project.remote) === repoKey(checkout.remote)),
			);

		const planRows = (bundle: FakeBundle): PlanRow[] => {
			const used = new Set<string>();

			return [
				...bundle.projects.map((entry): PlanRow => {
					const here = findProject(entry.name);
					const row = { kind: 'project' as const, name: entry.name };

					if (here) {
						return !entry.remote || !here.remote || here.remote === entry.remote
							? { ...row, status: 'exists', detail: here.path }
							: { ...row, status: 'other remote', detail: `local ${here.remote || 'no remote'}` };
					}

					if (!entry.remote) {
						return { ...row, status: 'missing', detail: 'no git remote — --path=<dir>' };
					}

					if (machine.projects.some((project) => project.path === clonePath(entry.name))) {
						return {
							...row,
							status: 'blocked',
							detail: `${clonePath(entry.name)} exists — --path=${clonePath(entry.name)} adopts it, or delete it`,
						};
					}

					// As crew's plan: a checkout of that remote already in the code folders, not one crew
					// has, stands in — one checkout for one project.
					const found = machine.scan.find(
						(checkout) =>
							!isKnown(checkout) &&
							!used.has(checkout.path) &&
							repoKey(checkout.remote) === repoKey(entry.remote ?? ''),
					);

					if (found) {
						used.add(found.path);

						return { ...row, status: 'found', detail: found.path };
					}

					return { ...row, status: 'clone', detail: clonePath(entry.name) };
				}),
				...bundle.workspaces.map((membership): PlanRow => {
					const row = { kind: 'workspace' as const, name: membership.name };
					const needs = membership.projects
						.map((member) => member.name)
						.filter((name) => !findProject(name));

					return findWorkspace(membership.name)
						? { ...row, status: 'exists' }
						: needs.length
							? { ...row, status: 'needs', detail: needs.join(', ') }
							: { ...row, status: 'ready' };
				}),
			];
		};

		const importProject = (
			entry: FakeBundle['projects'][number],
			options: {
				path?: string;
				replace?: boolean;
				rename?: string;
				setup?: string;
				env_cmd?: string;
			},
		): { row: PlanRow } | { error: string } => {
			const name = options.rename ?? entry.name;
			const here = findProject(name);

			if (here && !options.replace) {
				return { error: LINES.import_collision?.replace('store-api', name) ?? `${name} exists` };
			}

			if (!entry.remote && !options.path && !here) {
				return { error: `${name} has no git remote — --path=<dir>` };
			}

			const { remote = '', ...config } = entry;
			const path = options.path ?? here?.path ?? clonePath(name);
			const project: CrewProject = {
				...config,
				name,
				path,
				remote: here?.remote ?? remote,
				...(options.setup ? { setup: options.setup } : {}),
				...(options.env_cmd ? { env_cmd: options.env_cmd } : {}),
			};
			const isCloned = !options.path && !here;
			machine.projects = [...machine.projects.filter((other) => other.name !== name), project];

			return {
				row: {
					kind: 'project',
					name,
					status: here ? 'replaced' : isCloned ? 'imported (cloned)' : 'imported',
					detail: path,
				},
			};
		};

		const importWorkspace = (
			membership: FakeBundle['workspaces'][number],
		): { row: PlanRow } | { error: string } => {
			const needs = membership.projects.filter((member) => !findProject(member.name));

			if (needs.length) {
				return {
					error: `workspace ${membership.name} needs ${needs.map((member) => member.name).join(', ')} first`,
				};
			}

			if (findWorkspace(membership.name)) {
				return { error: `workspace '${membership.name}' exists` };
			}

			const workspace: FakeWorkspace = {
				name: membership.name,
				projects: membership.projects.map((member) => ({ ...member })),
				worktrees: [],
			};
			machine.workspaces.push(workspace);
			addWorktree(`${membership.name}/main`, workspace);

			return {
				row: {
					kind: 'workspace',
					name: membership.name,
					status: 'created',
					detail: `installing — crew setup status ${membership.name}/main`,
				},
			};
		};

		if (answers.has(command.type)) {
			const answer = answers.get(command.type);

			return json(typeof answer === 'function' ? answer(command) : answer);
		}

		switch (command.type) {
			case 'ls_projects':
				return json(machine.projects);
			case 'ls_workspaces':
				return json(
					machine.workspaces.map((workspace) => {
						const members = workspace.projects.map((project) => project.name);

						return {
							name: workspace.name,
							project_count: workspace.projects.length,
							projects: workspace.projects,
							worktrees: workspace.worktrees,
							dev_running: machine.worktrees.some(
								(worktree) => worktree.ref.startsWith(`${workspace.name}/`) && worktree.devRunning,
							),
							wires: machine.projects
								.filter((project) => members.includes(project.name))
								.flatMap((project) =>
									(project.bindings ?? []).flatMap((binding) => {
										const to = /\{\{\s*([^}./\s]+)/.exec(binding.value)?.[1];

										return to
											? [{ var: binding.var, from: project.name, to, ok: members.includes(to) }]
											: [];
									}),
								),
						};
					}),
				);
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
			case 'rm_repo_dry_run':
				return json(readGolden('rm-repo-dry-run.json'));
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
			case 'ls_bindings':
				return json(readGolden('ls-bindings.json'));
			case 'ls_bindings_preview':
				return json(readGolden('ls-bindings-preview.json'));
			case 'ls_bases': {
				const workspace = findWorkspace(command.workspace);

				// A project with no remote cannot be fetched: crew says so instead of a count.
				return json(
					(workspace?.projects ?? []).map((member, index) =>
						findProject(member.name)?.remote
							? {
									project: member.name,
									base: 'main',
									current: 'main',
									behind: index === 0 ? 3 : 0,
									ahead: 0,
								}
							: {
									project: member.name,
									base: 'main',
									current: 'main',
									behind: -1,
									ahead: 0,
									error: 'fetch failed: no remote',
								},
					),
				);
			}
			case 'scan_checkouts':
				return json(machine.scan.map((row) => ({ ...row, known: isKnown(row) })));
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
			case 'add_binding_scan':
				return json(readGolden('add-binding-scan.json'));
			case 'add_binding_dry_run':
				return command.value.includes('.foo')
					? json(readGolden('add-binding-dry-run-error.json'), 1)
					: json({
							...readGolden<object>('add-binding-dry-run.json'),
							var: command.var,
							server: command.server ?? '',
							value: command.value,
						});
			case 'rm_worktree_dry_run': {
				const [workspaceName = ''] = command.ref.split('/');
				const workspace = findWorkspace(workspaceName);
				const isLast = (workspace?.worktrees.length ?? 0) <= 1;

				return json(
					readGolden(isLast ? 'rm-worktree-dry-run-last.json' : 'rm-worktree-dry-run.json'),
				);
			}
			case 'rm_workspace_project_dry_run':
				return json(readGolden('rm-workspace-project-dry-run.json'));
			case 'import_plan': {
				const bundle = readBundle(command.bundle);

				return bundle ? json(planRows(bundle)) : refuse(BAD_BUNDLE);
			}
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
			case 'server_status':
				return json(readGolden('server-status.json'));
			case 'machines_ls':
				return json(machine.voiceMachines);
			case 'keys_status':
				return json(readGolden('server-keys.json'));
			case 'discord_status':
				return json(
					readGolden(
						machine.isDiscordSetUp ? 'server-discord-status.json' : 'server-discord-off.json',
					),
				);
			case 'phones_ls':
				return json(machine.phones);
			case 'tailscale_status':
				return json(machine.tailscale);
			case 'discord_channels':
				return machine.isDiscordSetUp
					? json(readGolden('server-discord-channels.json'))
					: refuse('Error: Discord is not set up here — crew server discord setup');
			case 'migrate_dry_run':
				// Under --json the moves are the document; the plan text is crew's narration.
				return json(
					machine.flatWorkspaces.map((name) => ({ workspace: name, ref: `${name}/main` })),
					0,
					machine.flatWorkspaces
						.map((name) => `${name}: ~/.crew/workspaces/${name} → ${name}/main\n`)
						.join(''),
				);
			case 'migrate': {
				const migrated = machine.flatWorkspaces.length;
				machine.flatWorkspaces = [];

				return json({ migrated }, 0, `Migrated ${migrated} workspaces.\n`);
			}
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
			case 'machines_rename': {
				const row = machine.voiceMachines.find((candidate) => candidate.id === command.id);

				if (!row) {
					return refuse(`no machine '${command.id}'`);
				}

				row.name = command.name;

				return json({ renamed: command.id, name: command.name });
			}
			case 'debug_tail':
				return ok('10:41:02 git worktree add …\n10:41:09 tmux new-window …\n');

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
			case 'update_project': {
				const project = findProject(command.name);

				if (!project) {
					return refuse(`no project '${command.name}'`);
				}

				if (command.setup !== undefined) {
					project.setup = command.setup;
				}

				if (command.env_cmd !== undefined) {
					project.env_cmd = command.env_cmd;
				}

				return said(`Setup for ${command.name}: ${project.setup ?? ''}`);
			}
			case 'rm_project':
				if (
					machine.worktrees.some((worktree) =>
						worktree.repos.some((repo) => repo.name === command.name),
					)
				) {
					return refuse(
						`repo '${command.name}' is still in a workstream — crew rm repo <ref> ${command.name} first`,
					);
				}

				machine.projects = machine.projects.filter((project) => project.name !== command.name);

				return said(`clone at ~/.crew/projects/${command.name} moved to the trash`);
			case 'dev_add': {
				const project = findProject(command.project);

				if (!project) {
					return refuse(`no project '${command.project}'`);
				}

				const servers = (project.dev_servers ?? []).filter(
					(server) => server.name !== (command.rename ?? command.name),
				);
				const before = (project.dev_servers ?? []).find(
					(server) => server.name === (command.rename ?? command.name),
				);
				const server = {
					name: command.name,
					command: command.cmd ?? before?.command ?? '',
					// As crew: an edit keeps what it was not given; --port=0 clears it.
					...((command.port ?? (command.rename ? before?.port : undefined))
						? { port: command.port ?? before?.port }
						: {}),
					...(command.dir ? { dir: command.dir } : {}),
				};

				project.dev_servers = [...servers, server];

				if (command.rename) {
					project.bindings = project.bindings?.map((binding) =>
						binding.server === command.rename ? { ...binding, server: command.name } : binding,
					);
				}

				return said(
					command.rename
						? `Renamed dev server '${command.rename}' → '${command.name}' in ${command.project}`
						: `Added dev server '${command.name}' to ${command.project}`,
				);
			}
			case 'dev_rm': {
				const project = findProject(command.project);

				if (!project) {
					return refuse(`no project '${command.project}'`);
				}

				project.dev_servers = (project.dev_servers ?? []).filter(
					(server) => server.name !== command.server,
				);

				return said(`Removed dev server '${command.server}' from ${command.project}`);
			}
			case 'add_binding': {
				const project = findProject(command.project);

				if (!project) {
					return refuse(`no project '${command.project}'`);
				}

				project.bindings = [
					...(project.bindings ?? []).filter(
						(binding) =>
							!(binding.var === command.var && (binding.server ?? '') === (command.server ?? '')),
					),
					{
						var: command.var,
						value: command.value,
						...(command.server ? { server: command.server } : {}),
					},
				];

				return said(`Bound ${command.var} for ${command.project} to ${command.value}`);
			}
			case 'add_binding_scan_apply':
				return json(readGolden('add-binding-scan-apply.json'));
			case 'rm_binding': {
				const project = findProject(command.project);

				if (project) {
					project.bindings = (project.bindings ?? []).filter(
						(binding) =>
							!(binding.var === command.var && (binding.server ?? '') === (command.server ?? '')),
					);
				}

				return said(`Removed binding ${command.var} from ${command.project}`);
			}
			case 'check_project':
				if (!findProject(command.project)) {
					return refuse(`no project '${command.project}'`);
				}

				machine.checks[command.project] = startRun([command.project]);

				return said(`Checking ${command.project}`);
			case 'add_workspace': {
				const missing = command.projects.find((name) => !findProject(name));

				if (missing) {
					return refuse(`no project '${missing}'`);
				}

				const existing = findWorkspace(command.name);
				const mode = command.direct ? 'direct' : 'worktree';

				if (existing) {
					const member = command.projects.find((name) =>
						existing.projects.some((project) => project.name === name),
					);

					if (member) {
						return refuse(`project '${member}' already in workspace`);
					}

					existing.projects.push(...command.projects.map((name) => ({ name, mode })));

					return said(`Added ${command.projects.join(', ')} to ${command.name}`);
				}

				const workspace: FakeWorkspace = {
					name: command.name,
					projects: command.projects.map((name) => ({ name, mode })),
					worktrees: [],
				};
				machine.workspaces.push(workspace);

				if (command.projects.length) {
					addWorktree(`${command.name}/main`, workspace);
				}

				return said(`Created workspace ${command.name}`);
			}
			case 'rm_workspace_project': {
				const workspace = findWorkspace(command.workspace);

				if (workspace) {
					workspace.projects = workspace.projects.filter(
						(project) => project.name !== command.project,
					);
				}

				return said(`Removed ${command.project} from ${command.workspace}'s worktrees`);
			}
			case 'rm_workspace':
				machine.workspaces = machine.workspaces.filter(
					(workspace) => workspace.name !== command.workspace,
				);
				machine.worktrees = machine.worktrees.filter(
					(worktree) => !worktree.ref.startsWith(`${command.workspace}/`),
				);

				return said(`Removed workspace ${command.workspace}`);
			case 'add_worktree': {
				const [workspaceName = ''] = command.ref.split('/');
				const workspace = findWorkspace(workspaceName);

				if (!workspace) {
					return refuse(`no workspace '${workspaceName}'`);
				}

				addWorktree(command.ref, workspace);

				return said(`Created ${command.ref}`);
			}
			case 'rm_worktree': {
				const [workspaceName = '', name] = command.ref.split('/');
				const workspace = findWorkspace(workspaceName);

				machine.worktrees = machine.worktrees.filter((worktree) => worktree.ref !== command.ref);

				if (workspace) {
					workspace.worktrees = workspace.worktrees.filter((other) => other !== name);
				}

				machine.trashBytes += 524_288_000;

				return said(`Removed ${command.ref}: checkouts moved to the trash`);
			}
			case 'rename_worktree': {
				const worktree = findWorktree(command.ref);
				const [workspaceName = '', name] = command.ref.split('/');

				if (!worktree) {
					return refuse(`no worktree ${command.ref}`);
				}

				if (worktree.devRunning) {
					return refuse(`${command.ref}: its servers run — crew dev stop ${command.ref} first`);
				}

				worktree.ref = `${workspaceName}/${command.name}`;
				const workspace = findWorkspace(workspaceName);

				if (workspace) {
					workspace.worktrees = workspace.worktrees.map((other) =>
						other === name ? command.name : other,
					);
				}

				return said(`Renamed ${command.ref} → ${worktree.ref}`);
			}
			case 'duplicate_worktree': {
				const [workspaceName = ''] = command.ref.split('/');
				const workspace = findWorkspace(workspaceName);

				if (!workspace) {
					return refuse(`no workspace '${workspaceName}'`);
				}

				const copy = addWorktree(`${workspaceName}/${command.name}`, workspace);
				copy.overrides = { ...(findWorktree(command.ref)?.overrides ?? {}) };

				return said(`Duplicated ${command.ref} as ${copy.ref}`);
			}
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
			case 'import_project': {
				const bundle = readBundle(command.bundle);
				const entry = bundle?.projects.find((project) => project.name === command.name);

				if (!bundle || !entry) {
					return refuse(bundle ? `no project '${command.name}' in the export` : BAD_BUNDLE);
				}

				const result = importProject(entry, command);

				return 'error' in result ? refuse(result.error) : json([result.row]);
			}
			case 'import_workspace': {
				const bundle = readBundle(command.bundle);
				const membership = bundle?.workspaces.find((workspace) => workspace.name === command.name);

				if (!bundle || !membership) {
					return refuse(bundle ? `no workspace '${command.name}' in the export` : BAD_BUNDLE);
				}

				const result = importWorkspace(membership);

				return 'error' in result ? refuse(result.error) : json([result.row]);
			}
			case 'import_all': {
				const bundle = readBundle(command.bundle);

				if (!bundle) {
					return refuse(BAD_BUNDLE);
				}

				const refused = planRows(bundle).filter(
					(row) => row.status === 'blocked' || row.status === 'missing',
				);

				if (refused.length) {
					return refuse(
						`these cannot go as they are; import them one by one: ${refused.map((row) => row.name).join(', ')}`,
					);
				}

				const rows = [
					...bundle.projects.flatMap((entry) => {
						if (findProject(entry.name) && !command.replace) {
							return [];
						}

						const result = importProject(entry, { replace: command.replace });

						return 'row' in result ? [result.row] : [];
					}),
					...bundle.workspaces.flatMap((membership) => {
						const result = findWorkspace(membership.name) ? null : importWorkspace(membership);

						return result && 'row' in result ? [result.row] : [];
					}),
				];

				return json(rows);
			}
			case 'trash_empty':
				machine.trashBytes = 0;

				return json(readGolden('trash-empty.json'));
			case 'clean':
				return json(readGolden('clean-dry-run.json'));
			case 'config_set':
				return said(`Set ${command.key}`);
			case 'config_refresh':
				return said('tmux config rewritten');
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
			case 'server_stop':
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
			case 'ls_chats':
				return json(machine.chats);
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
			case 'discord_off':
				machine.isDiscordSetUp = false;

				return json({ removed: ['discord.json', 'discord.key'] });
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
			case 'discord_text_channel':
				return json(
					readGolden('server-discord-setup.json'),
					0,
					command.channel === 'voice'
						? "messages: the voice channel's chat\n"
						: `messages: #${command.channel}\n`,
				);
			case 'export': {
				const projects = command.all
					? machine.projects
					: machine.projects.filter((project) => command.projects?.includes(project.name));
				const workspaces = command.all
					? machine.workspaces
					: machine.workspaces.filter((workspace) => command.workspaces?.includes(workspace.name));
				const short = workspaces.find((workspace) =>
					workspace.projects.some(
						(member) => !projects.some((project) => project.name === member.name),
					),
				);

				if (short) {
					return refuse(`workspace ${short.name} needs its projects — add them to --projects`);
				}

				const bundle: FakeBundle = {
					version: 2,
					projects: projects.map(({ path: _path, remote, ...rest }) => ({
						...rest,
						...(remote ? { remote } : {}),
					})),
					workspaces: workspaces.map(({ name, projects: members }) => ({
						name,
						projects: members,
					})),
				};

				return ok(
					`${JSON.stringify(bundle, null, 2)}\n`,
					`Wrote the bundle to stdout — ${plural(projects.length, 'project')}, ${plural(workspaces.length, 'workspace')}\n`,
				);
			}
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
			case 'rename_workstream': {
				const worktree = findWorktree(command.ref);
				const [project = '', name] = command.ref.split('/');

				if (!worktree) {
					return refuse(`no workstream ${command.ref}`);
				}

				if (worktree.devRunning) {
					return refuse(`${command.ref}: its servers run — crew dev stop ${command.ref} first`);
				}

				worktree.was = [...(worktree.was ?? []), name ?? ''];
				worktree.ref = `${project}/${command.name}`;
				const workspace = findWorkspace(project);

				if (workspace) {
					workspace.worktrees = workspace.worktrees.map((other) =>
						other === name ? command.name : other,
					);
				}

				return said(`Renamed ${command.ref} → ${worktree.ref}`);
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
			case 'rm_repo': {
				const worktree = findWorktree(command.ref);

				if (!worktree?.repos.some((repo) => repo.name === command.repo)) {
					return refuse(`${command.repo} is not in ${command.ref}`);
				}

				worktree.repos = worktree.repos.filter((repo) => repo.name !== command.repo);
				worktree.issues = worktree.issues.filter((issue) => issue.project !== command.repo);

				return said(`Removed ${command.repo} from ${command.ref}`);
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
			case 'task_ls':
				return json(
					Object.entries(machine.tasks)
						.filter(([ref]) => !command.ref || ref === command.ref)
						.flatMap(([ref, tasks]) => tasks.map((task) => ({ ref: `${ref}#${task.n}`, ...task }))),
				);
			// No TS reader: crew's goldens for these are Go-only.
			case 'fix':
			case 'doctor':
			// The rest of tasks and tools are the server's own: its tests stub crew for them.
			case 'task_hand':
			case 'task_reopen':
			case 'tool_ls':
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

	const runTaskArgv = async (argv: string[]): Promise<CrewRunResult> => {
		const command = readTaskArgv(argv);
		const machine = machines[LOCAL_MACHINE] as FakeMachine;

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
