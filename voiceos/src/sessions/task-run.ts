// What makes a task's session different from a workstream's main session: Claude Code's worktree
// hooks hand it crew's scratch copy (test/fixtures/shared/task-hook.json is the contract; the manager
// asks the same command for the folder its Claude starts in), and PreToolUse rules keep installs,
// dev servers and the main checkout with the main session (task-shell.ts) and its file edits in its
// own folder (task-edits.ts). The hooks only spawn crew.
import type {
	HookCallbackMatcher,
	HookEvent,
	HookInput,
	HookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk';
import { join, resolve } from 'node:path';
import { createLogger } from '../log.js';
import { crewBinary } from '../crew/adapter.js';
import { readCrewReason } from '../crew/reason.js';
import {
	WRITE_TOOL_MATCHER,
	isInside,
	refuseEdit,
	resolveReal,
	type EditGuard,
} from './task-edits.js';
import { TASK_ENV, refuseInTask, type MainCheckouts } from './task-shell.js';

const log = createLogger('task');

// Told to the task's Claude on every start, after crew's orientation: it is a task, it works in its
// copy, and how it reports. Constant per task, so a resumed task reads the same prompt.
export interface TaskBriefing {
	ref: string;
	id: string;
	isRepoless: boolean;
}

export const buildTaskOrientation = ({ ref, id, isRepoless }: TaskBriefing): string =>
	[
		`You are task ${ref} of this workstream, not its main session. You work beside it.`,
		isRepoless
			? 'This workstream has no repos: you work in its folder, where you are.'
			: `You work in your scratch copy, the folder you start in: a git worktree of every repo on branch task/${id}, from the main checkout's HEAD — no .env, no install, no ports. Commit your work there; the real checkouts are the main session's.`,
		'Installs, dev servers (crew dev) and the real checkout belong to the main session: ask it with ask_main when you need one of them.',
		'Keep your status block current with set_status (status, one sentence, label/value lines such as a PR or a branch). When the work is done, set_status done and stop. Call hand_over only when the developer asks you to: it gives the main session your status and branch as information.',
		'Work for another workstream is open_task there, never done here.',
	].join('\n');

// A task started from its main session's conversation: its first input, ahead of the task's own
// words, compacts that conversation to what the task needs and says where it works now. Pure.
export interface ForkCompact {
	ref: string;
	title: string;
	folder: string;
}

export const buildForkCompact = ({ ref, title, folder }: ForkCompact): string =>
	`/compact This conversation goes on as task ${ref} ("${title}"), no longer as the workstream's main session. Keep what that task needs from it: the decisions made, the files and code involved, what is known about the problem. The task now works in its own copy at ${folder}, not in the main checkout: every file it changes is under that folder.`;

// Said on a task's stream when it asked for the main session's context and there is none to copy.
export const FORK_UNAVAILABLE_NOTICE =
	"Started without the main session's context: the main session has no conversation yet.";

// Where a task may write: its file tools in its own folder (and Claude Code's plan files, which
// Plan mode writes), its shell kept out of the main checkouts. A repo-less workstream's task works
// in the workstream's own folder: there is no other checkout to keep it out of.
export interface TaskGuard {
	edits: EditGuard;
	checkouts: MainCheckouts;
}

export interface BuildTaskGuardParams {
	folder: string;
	isRepoless: boolean;
	// The main session's folders: its checkouts and the workstream's root.
	checkouts: string[];
	home: string;
	claudeConfigDir?: string | undefined;
}

export const buildTaskGuard = ({
	folder,
	isRepoless,
	checkouts,
	home,
	claudeConfigDir,
}: BuildTaskGuardParams): TaskGuard => {
	const own = resolveReal(folder);
	// As written and as the file system resolves it: a command may name either.
	const paths = isRepoless
		? []
		: [...new Set(checkouts.flatMap((path) => [resolve(path), resolveReal(path)]))].filter(
				(path) => !isInside(own, path) && !isInside(path, own),
			);

	return {
		edits: { folder, allowed: [folder, join(claudeConfigDir ?? join(home, '.claude'), 'plans')] },
		checkouts: { paths, cwd: folder, home },
	};
};

const deny = (reason: string): HookJSONOutput => ({
	hookSpecificOutput: {
		hookEventName: 'PreToolUse',
		permissionDecision: 'deny',
		permissionDecisionReason: reason,
	},
});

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
	guard: TaskGuard;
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
	guard,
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
						const refusal = refuseInTask(command, guard.checkouts);

						if (!refusal) {
							return {};
						}

						log.info('refused in a task', { ref });

						return deny(refusal);
					},
				],
			},
			{
				matcher: WRITE_TOOL_MATCHER,
				hooks: [
					async (input) => {
						const tool = input.hook_event_name === 'PreToolUse' ? input.tool_name : '';
						const refusal =
							input.hook_event_name === 'PreToolUse'
								? refuseEdit(guard.edits, tool, input.tool_input)
								: null;

						if (!refusal) {
							return {};
						}

						// The tool only: the path is the developer's.
						log.info('edit refused outside the task folder', { ref, tool });

						return deny(refusal);
					},
				],
			},
		],
	};
};
