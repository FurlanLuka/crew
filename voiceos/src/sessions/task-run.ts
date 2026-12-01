// What makes a task's session different from a workstream's main session: Claude Code's worktree
// hooks hand it crew's scratch copy (test/fixtures/shared/task-hook.json is the contract), a
// PreToolUse rule keeps installs and dev servers with the main session, and its orientation tells it
// to enter that copy first. The rules are pure; the hooks only spawn crew.
import type { HookCallbackMatcher, HookEvent, HookInput } from '@anthropic-ai/claude-agent-sdk';
import { createLogger } from '../log.js';
import { crewBinary } from '../crew/adapter.js';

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

// The words of one command, environment assignments and wrappers (sudo, env, npx's own name) left out.
const readWords = (part: string): string[] => {
	const words = part.split(/\s+/).filter(Boolean);
	let at = 0;

	while (at < words.length) {
		const word = words[at] as string;

		if (
			/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) ||
			word === 'sudo' ||
			word === 'env' ||
			word === 'time' ||
			word === 'exec'
		) {
			at++;
			continue;
		}

		break;
	}

	// Quotes and a closing subshell's ')' are not part of the word.
	return words.slice(at).map((word) => word.replace(/^['"(]+|['")]+$/g, ''));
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

const isRefusedCommand = (words: string[]): boolean => {
	const [tool, verb, next] = words;
	const name = tool?.split('/').pop();

	if (!name) {
		return false;
	}

	// yarn alone installs; python -m pip install is pip.
	if (name === 'yarn' && verb === undefined) {
		return true;
	}

	if ((name === 'python' || name === 'python3') && verb === '-m') {
		return isRefusedCommand(words.slice(2));
	}

	if (name === 'go' && verb === 'mod' && next === 'download') {
		return true;
	}

	if (name === 'crew' && verb === 'dev') {
		return true;
	}

	return INSTALLS.some((install) => install.tool === name && install.verbs.includes(verb ?? ''));
};

// Why a task session may not run a Bash command, or null when it may: installs and crew's dev
// servers belong to the main session, whose checkout has the .env, the ports and the install. Pure.
export const refuseInTask = (command: string): string | null =>
	splitCommands(command).some((part) => isRefusedCommand(readWords(part))) ? IN_TASK_REFUSAL : null;

// Told to the task's Claude on every start, after crew's orientation: it is a task, its copy is
// entered first, and how it reports. Constant per task, so a resumed task reads the same prompt.
export interface TaskBriefing {
	ref: string;
	id: string;
	isRepoless: boolean;
}

export const buildTaskOrientation = ({ ref, id, isRepoless }: TaskBriefing): string =>
	[
		`You are task ${ref} of this workstream, not its main session. You work beside it and hand your result back.`,
		isRepoless
			? 'This workstream has no repos: work in its folder, where you are.'
			: `Before anything else, enter your scratch copy: call EnterWorktree with name "${id}". It is a git worktree of every repo on branch task/${id}, from the main checkout's HEAD — no .env, no install, no ports. Commit your work there.`,
		'Installs, dev servers (crew dev) and the real checkout belong to the main session: ask it with ask_main when you need one of them.',
		'Keep your status block current with set_status (status, one sentence, label/value lines such as a PR or a branch). When the work is done, set_status done and hand_over: the main session gets your status and branch as information.',
		'Work for another workstream is open_task there, never done here.',
	].join('\n');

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

const reasonOf = (stderr: string, code: number): string =>
	stderr.trim().replace(/^Error:\s*/, '') || `crew exited ${code}`;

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
							const reason = reasonOf(result.stderr, result.code);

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
								reason: reasonOf(result.stderr, result.code),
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
