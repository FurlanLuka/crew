// A workstream's tasks and the machine's tools, as crew keeps them (crew task ls --json, crew tool
// ls --json; goldens task-ls.json and tool-ls.json). The server never keeps its own copy of a task:
// every change is a crew command, and the next listing is the truth. Browser-safe.
import type { WorktreeInfo } from './protocol.js';
import { MAIN_MACHINE, baseRef, joinRef, machineOf, splitRef, toTaskRef } from './machine-ref.js';

export const TASK_STATUSES = ['not_started', 'working', 'waiting', 'needs_you', 'done'] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
	not_started: 'Not started',
	working: 'Working',
	waiting: 'Waiting',
	needs_you: 'Needs you',
	done: 'Done',
};

export interface TaskFact {
	label: string;
	value: string;
}

// One task as crew lists it. Refs inside (from, about, report.to) are as the task's own machine
// knows them: a bare ref is a workstream there, "<machine>:<ref>" one elsewhere.
export interface TaskInfo {
	n: number;
	id: string;
	title: string;
	body?: string;
	status: TaskStatus;
	summary?: string;
	facts?: TaskFact[];
	budget: { limit?: number; spent: number; run?: number };
	rounds: { limit?: number; count: number };
	scratch?: { path?: string; branch: string; repos: string[] };
	session?: string;
	run?: { id: string; owner: number; started: string };
	// Its first run starts from the main session's conversation, compacted (crew task add --fork-main).
	fork_main?: boolean;
	// The server process whose session of it is open: crew refuses a close meanwhile.
	attached?: number;
	from?: string;
	about?: string;
	handed?: string;
	// What the hand-over tells the main session (crew's own text), while it is handed.
	hand_text?: string;
	report?: { to: string; pending: boolean };
	created: string;
	updated: string;
	closed?: string;
}

// The one set of limits on a task's text, crew's (test/fixtures/shared/task-limits.json is the
// contract): Set up's commands refuse what crew would, and a task crew kept always crosses machines.
export const TASK_LIMITS = {
	title: 200,
	summary: 1000,
	body: 20_000,
	factLabel: 40,
	factValue: 300,
	facts: 20,
	// A tool is a label on a button; its prompt becomes a task body when run as one.
	toolName: 40,
} as const;

// Text cut to a limit counted as crew counts it (UTF-16 units, JS's own length), an ellipsis in
// place of what is cut: crew's truncate. Pure.
export const truncateTo = (text: string, limit: number): string => {
	if (text.length <= limit) {
		return text;
	}

	let out = '';

	for (const char of text) {
		if (out.length + char.length > limit - 1) {
			break;
		}

		out += char;
	}

	return `${out}…`;
};

export type ToolWhere = 'main' | 'task';

export interface ToolInfo {
	id: string;
	name: string;
	prompt: string;
	last?: ToolWhere;
}

export const isTaskClosed = (task: TaskInfo): boolean => Boolean(task.closed);

// How long a closed task stays listed: long enough to read what it did.
export const CLOSED_TASK_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

// Which of crew's tasks the server keeps: every open one, a closed one while recent, and one whose
// report to another machine is still owed (the main delivers it from this list).
export const keepListedTask = (task: TaskInfo, now: number): boolean =>
	!task.closed ||
	Boolean(task.report?.pending) ||
	now - Date.parse(task.closed) < CLOSED_TASK_KEPT_MS;

// What a task's agent may still spend in this run, for Claude Code's maxBudgetUsd: nothing when no
// budget is set. crew refuses the start at the limit, so a positive number is the usual answer.
export const readBudgetLeft = (task: TaskInfo): number | null => {
	const { limit, spent, run } = task.budget;

	return limit && limit > 0 ? Math.max(0, limit - spent - (run ?? 0)) : null;
};

// A task's session label: its number and title.
export const describeTask = (task: Pick<TaskInfo, 'n' | 'title'>): string =>
	`#${task.n} ${task.title}`;

// One task of a workstream, by its session's full ref.
export const findTask = (tasks: Record<string, TaskInfo[]>, ref: string): TaskInfo | undefined => {
	const n = splitRef(ref).task;

	return n === null ? undefined : tasks[baseRef(ref)]?.find((task) => task.n === n);
};

// A report another machine owes, read from a closed task there: where it goes, as the main knows
// that workstream. null: nothing pending, or crew delivers it itself (the sender is on the task's
// own machine).
export interface PendingReport {
	// The closed task, as the main knows it ("vm1:store/main#3").
	origin: string;
	// The sender's workstream, as the main knows it.
	to: string;
	closed: string;
	// Unique per closing: what keeps a delivery from going twice.
	key: string;
}

// A sender "<machine>:<ref>" as the task's machine names it, as the main knows that workstream:
// MAIN_MACHINE there is the main itself. null: a sender on the task's own machine, which crew
// reported to itself.
export const toMainRef = (sender: string): string | null => {
	const { machine, local } = splitRef(sender);

	if (machine === null) {
		return null;
	}

	return machine === MAIN_MACHINE ? baseRef(local) : joinRef(machine, baseRef(local));
};

export const readPendingReport = (workstream: string, task: TaskInfo): PendingReport | null => {
	if (!task.closed || !task.report?.pending) {
		return null;
	}

	const to = toMainRef(task.report.to);

	if (to === null) {
		return null;
	}

	const origin = toTaskRef(workstream, task.n);

	return { origin, to, closed: task.closed, key: `${origin}@${task.closed}` };
};

// A task as another machine names it: "<machine>:<ref>#<n>", the main as MAIN_MACHINE. What a
// report's --about says, and what --from says for a sender elsewhere.
export const nameFromMachine = (ref: string, machine: string | null): string => {
	const owner = machineOf(ref);

	if (owner === machine) {
		return splitRef(ref).local;
	}

	return joinRef(owner ?? MAIN_MACHINE, splitRef(ref).local);
};

// A task's session as its workstream's facts make it: it starts in the workstream's folder, where
// Claude Code's worktree hooks give it its scratch copy. Shared with a remote's host, which starts
// task sessions from the same facts. Pure.
export const toTaskSessionInfo = (
	workstream: WorktreeInfo,
	task: Pick<TaskInfo, 'n' | 'title'>,
): WorktreeInfo => ({
	ref: toTaskRef(workstream.ref, task.n),
	label: describeTask(task),
	branch: '',
	cwd: workstream.root ?? workstream.cwd,
	dirs: [],
	isPinned: false,
	...(workstream.root ? { root: workstream.root } : {}),
	...(workstream.isRepoless ? { isRepoless: true as const } : {}),
});
