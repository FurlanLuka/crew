// What makes a task's session different from a workstream's main session: Claude Code's worktree
// hooks hand it crew's scratch copy (test/fixtures/shared/task-hook.json is the contract; the manager
// asks the same command for the folder its Claude starts in), and a PreToolUse rule keeps installs
// and dev servers with the main session. The rules are pure; the hooks only spawn crew.
import type { HookCallbackMatcher, HookEvent, HookInput } from '@anthropic-ai/claude-agent-sdk';
import { createLogger } from '../log.js';
import { crewBinary } from '../crew/adapter.js';
import { readCrewReason } from '../crew/reason.js';

const log = createLogger('task');

export const TASK_ENV = 'CREW_TASK';

export const IN_TASK_REFUSAL =
	'Not in a task: that belongs to the main session (it owns installs, dev servers and the real checkout). Ask it with ask_main, or say in your status what it should run.';

// One shell command split at its separators, so `cd x && npm install` is read command by command.
const splitCommands = (command: string): string[] =>
	command
		.split(/&&|\|\||;|\||\n|\$\(|`/)
		.map((part) => part.trim())
		.filter(Boolean);

const isAssignment = (word: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);

// Words the shell reads before the command they run: wrappers (with their own options) and the
// keywords a command can follow.
const WRAPPERS = new Set(['sudo', 'command', 'exec', 'builtin', 'time', 'nohup', 'eval']);
const SHELL_KEYWORDS = new Set(['{', 'if', 'elif', 'then', 'else', 'while', 'until', 'do', '!']);
// A wrapper's options that take the next word as their value: sudo -u me, exec -a name.
const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
	// --user=me carries its own value: only the spaced forms are listed.
	sudo: new Set([
		'-u',
		'-g',
		'-h',
		'-p',
		'-C',
		'-D',
		'-r',
		'-t',
		'-T',
		'-U',
		'-R',
		'--user',
		'--group',
		'--host',
		'--prompt',
		'--close-from',
		'--chdir',
		'--role',
		'--type',
		'--command-timeout',
		'--other-user',
		'--chroot',
	]),
	exec: new Set(['-a']),
};

// Where the command word is, from at: past wrappers and their options (timeout's duration, nice's
// -n value) and shell keywords; assignments stay for the caller. Pure.
const skipWrapper = (words: string[], at: number): number => {
	const word = words[at] ?? '';

	const skipFlags = (from: number, withValue = new Set<string>()) => {
		let next = from;

		while (words[next]?.startsWith('-')) {
			// -- ends the options: the command is next.
			if (words[next] === '--') {
				return next + 1;
			}

			next += withValue.has(words[next] as string) ? 2 : 1;
		}

		return next;
	};

	if (SHELL_KEYWORDS.has(word)) {
		return at + 1;
	}

	// command -v pnpm only looks a command up: nothing runs.
	if (word === 'command' && (words[at + 1] === '-v' || words[at + 1] === '-V')) {
		return words.length;
	}

	if (WRAPPERS.has(word)) {
		return skipFlags(at + 1, WRAPPER_VALUE_FLAGS[word]);
	}

	if (word === 'nice') {
		return words[at + 1] === '-n' ? at + 3 : skipFlags(at + 1);
	}

	if (word === 'timeout') {
		let next = at + 1;

		while (words[next]?.startsWith('-')) {
			// -s KILL, -k 5: options with a value.
			next += words[next] === '-s' || words[next] === '-k' ? 2 : 1;
		}

		return next + 1;
	}

	return at;
};

// Quotes and a subshell's parentheses are not part of a word.
const toShellWords = (part: string): string[] =>
	part
		.split(/\s+/)
		.filter(Boolean)
		.map((word) => word.replace(/^['"(]+|['")]+$/g, ''))
		.filter(Boolean);

// The words of one command, environment assignments, wrappers (sudo, env, timeout 5) and shell
// keywords left out.
const readWords = (part: string): string[] => {
	const words = toShellWords(part);
	let at = 0;

	while (at < words.length) {
		const word = words[at] as string;
		const next = skipWrapper(words, at);

		if (next !== at) {
			at = next;
		} else if (isAssignment(word) || word === 'env') {
			at++;
		} else {
			break;
		}
	}

	return words.slice(at);
};

const INSTALLS: { tool: string; verbs: string[] }[] = [
	{ tool: 'npm', verbs: ['install', 'i', 'ci', 'add', 'update'] },
	{ tool: 'pnpm', verbs: ['install', 'i', 'add', 'update'] },
	{ tool: 'yarn', verbs: ['install', 'add'] },
	{ tool: 'bun', verbs: ['install', 'i', 'add'] },
	{ tool: 'pip', verbs: ['install'] },
	{ tool: 'pip3', verbs: ['install'] },
	{ tool: 'uv', verbs: ['sync', 'pip', 'add'] },
	{ tool: 'poetry', verbs: ['install', 'add'] },
	{ tool: 'mise', verbs: ['install'] },
	{ tool: 'brew', verbs: ['install'] },
	{ tool: 'cargo', verbs: ['fetch', 'install'] },
	{ tool: 'bundle', verbs: ['install'] },
	{ tool: 'gem', verbs: ['install'] },
	{ tool: 'composer', verbs: ['install', 'require'] },
];

// Alone, these install.
const INSTALLS_ALONE = new Set(['pnpm', 'yarn', 'bundle']);

// crew's commands that touch the real checkout, its install or its servers.
const CREW_REFUSED = new Set(['dev', 'setup', 'verify', 'fix']);

// Flags that take the next word as their value (`pnpm -C store-api install`, `vite --port 3000`).
const VALUE_FLAGS = new Set([
	'-C',
	'--prefix',
	'--cwd',
	'--dir',
	'--filter',
	'-F',
	'-w',
	'--workspace',
	'--port',
	'--host',
	'--config',
]);

const SHELLS = new Set(['sh', 'bash', 'zsh']);
const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const SCRIPT_TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const DEV_SCRIPTS = new Set(['dev', 'start', 'serve']);

// The words after a tool's leading flags and their values.
const skipFlags = (words: string[]): string[] => {
	let at = 0;

	while (at < words.length && (words[at] as string).startsWith('-')) {
		const flag = words[at] as string;

		at += !flag.includes('=') && VALUE_FLAGS.has(flag) ? 2 : 1;
	}

	return words.slice(at);
};

const isRefusedCommand = (words: string[]): boolean => {
	const [tool, ...rest] = words;
	const name = tool?.split('/').pop();

	if (!name) {
		return false;
	}

	// sh -c "…", bash -lc '…': the command inside (already split at its separators).
	if (SHELLS.has(name)) {
		const at = rest.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));

		return at >= 0 && isRefusedCommand(rest.slice(at + 1));
	}

	// npx vite, python -m pip install: the tool they run.
	if (RUNNERS.has(name)) {
		return isRefusedCommand(skipFlags(rest));
	}

	if ((name === 'python' || name === 'python3') && rest[0] === '-m') {
		return isRefusedCommand(rest.slice(1));
	}

	const args = skipFlags(rest);
	const [verb, next] = args;

	if (name === 'vite') {
		return verb === undefined || verb === 'dev' || verb === 'serve';
	}

	if (verb === undefined) {
		return INSTALLS_ALONE.has(name);
	}

	if (name === 'crew') {
		return CREW_REFUSED.has(verb);
	}

	if (name === 'next') {
		return verb === 'dev';
	}

	if (name === 'go') {
		return verb === 'mod' && next === 'download';
	}

	if (SCRIPT_TOOLS.has(name)) {
		// npm run dev, pnpm dev, npm start: the dev server, the main session's. npm runs only start
		// without run.
		const isRun = verb === 'run' || verb === 'run-script';
		const script = isRun ? skipFlags(args.slice(1))[0] : verb;

		if (script && DEV_SCRIPTS.has(script) && (isRun || name !== 'npm' || script === 'start')) {
			return true;
		}

		// pnpm exec vite, yarn dlx next dev, bun x vite.
		if (verb === 'exec' || verb === 'dlx' || verb === 'x') {
			return isRefusedCommand(skipFlags(args.slice(1)));
		}
	}

	return INSTALLS.some((install) => install.tool === name && install.verbs.includes(verb));
};

export const TASK_OWN_REFUSAL =
	"Not in a task: its claim, budget, rounds, spend and session marks are the developer's and Voice OS's, and CREW_TASK stays as it is. Say in your status what should change.";

// crew's task flags only the developer and Voice OS set: the limits, the spend, the report and the
// open-session mark. crew refuses the first three under CREW_TASK; these stay refused without it.
const TASK_OWN_FLAGS = [
	'--budget',
	'--rounds',
	'--spent-run',
	'--reported',
	'--attached',
	'--detached',
];
const TASK_FLAGGED_VERBS = new Set(['set', 'add']);
// The claim on a run is Voice OS's: a task never takes or drops one itself.
const TASK_CLAIM_VERBS = new Set(['start', 'stop']);

const isTaskOwnCommand = (words: string[]): boolean => {
	const [tool, ...rest] = words;

	if (tool?.split('/').pop() !== 'crew') {
		return false;
	}

	const [noun, verb = '', ...args] = skipFlags(rest);

	if (noun !== 'task') {
		return false;
	}

	return (
		TASK_CLAIM_VERBS.has(verb) ||
		(TASK_FLAGGED_VERBS.has(verb) &&
			args.some((arg) => TASK_OWN_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))))
	);
};

const isTaskAssignment = (word: string): boolean => word.startsWith(`${TASK_ENV}=`);
// The builtins that set, export or unexport a shell variable: export -n, declare -x, typeset.
const VARIABLE_BUILTINS = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);

// A variable builtin that changes CREW_TASK: an assignment, an un-export (export -n), or naming it
// to local, declare or typeset, which shadows it with an unset copy. Only reads pass: readonly, a
// bare export, declare -p and typeset -p.
const isTaskVariableChange = (command: string, args: string[]): boolean => {
	if (!VARIABLE_BUILTINS.has(command)) {
		return false;
	}

	if (args.some(isTaskAssignment)) {
		return true;
	}

	if (!args.includes(TASK_ENV)) {
		return false;
	}

	switch (command) {
		case 'export':
			return args.some((arg) => /^-[a-z]*n/.test(arg));
		case 'readonly':
			return false;
		case 'declare':
		case 'typeset':
			return !args.some((arg) => /^-[a-z]*p/.test(arg));
		default:
			return true;
	}
};

// env's own options up to the command it runs: one that unsets CREW_TASK, empties the environment
// or sets CREW_TASK anew.
const isEnvOverride = (args: string[]): boolean => {
	for (let at = 0; at < args.length; at++) {
		const arg = args[at] as string;

		if (
			arg === '-i' ||
			arg === '--ignore-environment' ||
			arg === '-' ||
			arg === `-u${TASK_ENV}` ||
			arg === `--unset=${TASK_ENV}` ||
			((arg === '-u' || arg === '--unset') && args[at + 1] === TASK_ENV) ||
			isTaskAssignment(arg)
		) {
			return true;
		}

		if (!arg.startsWith('-') && !isAssignment(arg)) {
			return false;
		}
	}

	return false;
};

// What would run with CREW_TASK unset or replaced, and so outside the task's rules: CREW_TASK= as an
// assignment ahead of a command (or alone, or exported), unset CREW_TASK, or env unsetting or
// emptying it. Only as the shell reads a command: a word in a grep pattern or a file name is not one.
const isTaskEnvOverride = (part: string): boolean => {
	const words = toShellWords(part);
	let at = 0;

	while (at < words.length) {
		const word = words[at] as string;
		const next = skipWrapper(words, at);

		if (isTaskAssignment(word)) {
			return true;
		}

		if (next === at && !isAssignment(word)) {
			break;
		}

		at = next === at ? at + 1 : next;
	}

	const [command = '', ...args] = words.slice(at);

	// sh -c "unset CREW_TASK; …": the command inside (already split at its separators).
	if (SHELLS.has(command.split('/').pop() ?? '')) {
		const inside = args.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));

		return inside >= 0 && isTaskEnvOverride(args.slice(inside + 1).join(' '));
	}

	switch (command) {
		case 'env':
			return isEnvOverride(args);
		case 'unset':
			return args.includes(TASK_ENV);
		default:
			return isTaskVariableChange(command, args);
	}
};

// Why a task session may not run a Bash command, or null when it may: installs, dev servers and
// crew's commands on the real checkout belong to the main session, whose checkout has the .env, the
// ports and the install; a task's own limits and its CREW_TASK are never its to change. Pure.
export const refuseInTask = (command: string): string | null => {
	const parts = splitCommands(command);

	if (parts.some((part) => isTaskEnvOverride(part) || isTaskOwnCommand(readWords(part)))) {
		return TASK_OWN_REFUSAL;
	}

	return parts.some((part) => isRefusedCommand(readWords(part))) ? IN_TASK_REFUSAL : null;
};

// Told to the task's Claude on every start, after crew's orientation: it is a task, it works in its
// copy, and how it reports. Constant per task, so a resumed task reads the same prompt.
export interface TaskBriefing {
	ref: string;
	id: string;
	isRepoless: boolean;
}

export const buildTaskOrientation = ({ ref, id, isRepoless }: TaskBriefing): string =>
	[
		`You are task ${ref} of this workstream, not its main session. You work beside it and hand your result back.`,
		isRepoless
			? 'This workstream has no repos: you work in its folder, where you are.'
			: `You work in your scratch copy, the folder you start in: a git worktree of every repo on branch task/${id}, from the main checkout's HEAD — no .env, no install, no ports. Commit your work there; the real checkouts are the main session's.`,
		'Installs, dev servers (crew dev) and the real checkout belong to the main session: ask it with ask_main when you need one of them.',
		'Keep your status block current with set_status (status, one sentence, label/value lines such as a PR or a branch). When the work is done, set_status done and hand_over: the main session gets your status and branch as information.',
		'Work for another workstream is open_task there, never done here.',
	].join('\n');

// What a task's status says when Claude Code stopped its run at the budget.
export const BUDGET_STOP_SUMMARY = 'Stopped: its budget for this run is spent';

// A run's spend, read off the SDK's total_cost_usd: a running total for the query, so the latest
// one is what it cost, never a sum of them. A resumed conversation's total goes on from what it had
// spent before (base); a total that drops (a /clear, a conversation that could not be resumed)
// starts over, what came before it kept (banked). A zeroed total (a crash, an interrupt) says
// nothing. Pure.
export interface RunSpend {
	banked: number;
	base: number;
	last: number;
}

export const startRunSpend = (base = 0): RunSpend => ({ banked: 0, base, last: base });

export const addCostTotal = (spend: RunSpend, total: number): RunSpend => {
	if (!(total > 0)) {
		return spend;
	}

	return total < spend.last
		? { banked: spend.banked + spend.last - spend.base, base: 0, last: total }
		: { ...spend, last: total };
};

// Rounded to the cent's hundredth: crew keeps dollars, and a float's tail is noise.
export const readRunSpent = ({ banked, base, last }: RunSpend): number =>
	Math.round((banked + last - base) * 10_000) / 10_000;

export type SpawnCrew = (
	args: string[],
	options: { stdin: string; env: Record<string, string | undefined> },
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const spawnCrewHook: SpawnCrew = async (args, { stdin, env }) => {
	const child = Bun.spawn([crewBinary(), ...args], {
		stdin: new Blob([stdin]),
		stdout: 'pipe',
		stderr: 'pipe',
		env,
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	return { code, stdout, stderr };
};

export interface CreateTaskHooksParams {
	// The task as this machine knows it: CREW_TASK.
	ref: string;
	env: Record<string, string | undefined>;
	spawn?: SpawnCrew;
}

// The fixture's command for each event: crew task worktree create|remove, the hook's JSON on stdin.
export const TASK_HOOK_COMMANDS = {
	WorktreeCreate: ['task', 'worktree', 'create'],
	WorktreeRemove: ['task', 'worktree', 'remove'],
} as const;

export const createTaskHooks = ({
	ref,
	env,
	spawn = spawnCrewHook,
}: CreateTaskHooksParams): Partial<Record<HookEvent, HookCallbackMatcher[]>> => {
	const run = (event: keyof typeof TASK_HOOK_COMMANDS, input: HookInput) =>
		spawn([...TASK_HOOK_COMMANDS[event]], {
			stdin: JSON.stringify(input),
			env: { ...env, [TASK_ENV]: ref },
		});

	return {
		WorktreeCreate: [
			{
				hooks: [
					async (input) => {
						const result = await run('WorktreeCreate', input);
						const path = result.stdout.trim();

						if (result.code !== 0 || !path) {
							const reason = readCrewReason(result.stderr, result.code);

							log.warn('scratch copy not made', { ref, reason });

							// No path: Claude Code makes no worktree of its own instead.
							return {
								decision: 'block',
								reason: `crew could not make the scratch copy: ${reason}`,
							};
						}

						log.info('scratch copy', { ref, path });

						return { hookSpecificOutput: { hookEventName: 'WorktreeCreate', worktreePath: path } };
					},
				],
			},
		],
		WorktreeRemove: [
			{
				hooks: [
					async (input) => {
						const result = await run('WorktreeRemove', input);

						if (result.code !== 0) {
							log.warn('scratch copy not removed', {
								ref,
								reason: readCrewReason(result.stderr, result.code),
							});
						}

						return {};
					},
				],
			},
		],
		PreToolUse: [
			{
				matcher: 'Bash',
				hooks: [
					async (input) => {
						const command =
							input.hook_event_name === 'PreToolUse'
								? String((input.tool_input as { command?: unknown } | undefined)?.command ?? '')
								: '';
						const refusal = refuseInTask(command);

						if (!refusal) {
							return {};
						}

						log.info('refused in a task', { ref });

						return {
							hookSpecificOutput: {
								hookEventName: 'PreToolUse',
								permissionDecision: 'deny',
								permissionDecisionReason: refusal,
							},
						};
					},
				],
			},
		],
	};
};
