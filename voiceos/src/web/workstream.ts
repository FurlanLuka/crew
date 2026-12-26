// What the page says about a workstream and its tasks: the sidebar's rows, a task's status block and
// actions, Home's groups and projects. crew owns every task record (state.tasks); this only reads it. Pure.
import { isActive } from '../shared/active.js';
import { layoutBar } from '../shared/groups.js';
import {
	baseRef,
	isChatRef,
	isSetupRef,
	isTaskRef,
	splitRef,
	toTaskRef,
} from '../shared/machine-ref.js';
import { listWaitingRefs, parentView, readSessionLabel } from '../shared/machines.js';
import type { Session, SessionGroup, State, View } from '../shared/protocol.js';
import {
	findTask,
	TASK_STATUS_LABELS,
	type TaskFact,
	type TaskInfo,
	type TaskStatus,
	type ToolInfo,
	type ToolWhere,
} from '../shared/tasks.js';
import { readWorkLabel } from '../shared/work-label.js';
import { formatAge } from '../state/working.js';
import { type Badge, readLastLine } from './derive.js';
import { countOf } from './count.js';

// Shape and colour both change, as every status mark on the page does.
export const TASK_DOT: Record<TaskStatus, string> = {
	not_started: 'ring',
	working: 'run',
	waiting: 'wait',
	needs_you: 'needs',
	done: 'ok',
};

// A task handed over is the main session's work now: neutral, never "needs you", whatever its status.
export const taskDotOf = (task: Pick<TaskInfo, 'status' | 'closed' | 'handed'>): string =>
	task.closed ? 'ring' : task.handed ? 'handed' : TASK_DOT[task.status];

export const isTaskNeedingYou = (task: TaskInfo): boolean =>
	!task.closed && !task.handed && task.status === 'needs_you';

export const readTask = (state: State, ref: string): TaskInfo | undefined =>
	isTaskRef(ref) ? findTask(state.tasks, ref) : undefined;

export interface WorkstreamTasks {
	// Newest first: the one just made is the one looked for.
	open: TaskInfo[];
	closed: TaskInfo[];
}

export const listWorkstreamTasks = (state: State, workstream: string): WorkstreamTasks => {
	const tasks = [...(state.tasks[workstream] ?? [])].sort((a, b) => b.n - a.n);

	return {
		open: tasks.filter((task) => !task.closed),
		closed: tasks.filter((task) => task.closed),
	};
};

const ageSince = (iso: string | undefined, now: number): string | null => {
	const at = iso ? Date.parse(iso) : Number.NaN;

	return Number.isNaN(at) ? null : formatAge(now - at);
};

// Which limit stopped a task, if one did: the only time a budget or a round count is shown.
export const describeLimitHit = (task: Pick<TaskInfo, 'budget' | 'rounds'>): string | null => {
	const { limit, spent } = task.budget;

	if (limit && spent >= limit) {
		return `spent its $${limit}`;
	}

	if (task.rounds.limit && task.rounds.count >= task.rounds.limit) {
		return `${countOf(task.rounds.limit, 'run')}, its limit`;
	}

	return null;
};

// A task's row in the sidebar: its status word, and the few words that matter for that status.
export const describeTaskRow = (task: TaskInfo, now: number): string => {
	const label = TASK_STATUS_LABELS[task.status];

	if (task.closed) {
		return `Closed${ageSince(task.closed, now) ? ` · ${ageSince(task.closed, now)} ago` : ''}`;
	}

	if (task.handed) {
		return 'Handed over · to the main session';
	}

	const detail =
		task.status === 'working'
			? ageSince(task.run?.started ?? task.updated, now)
			: task.status === 'needs_you'
				? (describeLimitHit(task) ?? task.summary)
				: task.from
					? `opened by ${task.from}`
					: task.status === 'waiting'
						? task.summary
						: null;

	return detail ? `${label} · ${detail}` : label;
};

// The head beside a task's title: its status and how long it has been so.
export const describeTaskMeta = (task: TaskInfo, now: number): string => {
	if (task.closed) {
		return 'Closed';
	}

	const age = ageSince(task.status === 'working' ? task.run?.started : task.updated, now);

	if (task.status === 'not_started' || !age) {
		return TASK_STATUS_LABELS[task.status];
	}

	return `${TASK_STATUS_LABELS[task.status]} · ${task.status === 'working' ? age : `${age} ago`}`;
};

export interface StatusBlock {
	dot: string;
	label: string;
	// "updated 20s ago", or where a note came from.
	note: string | null;
	sentence: string | null;
	facts: TaskFact[];
	// A note's own text: what a task that has not run yet is about.
	body: string | null;
}

// What a task says about itself: crew's record here, the chat API's task in Voice OS.
export type TaskStory = Pick<
	TaskInfo,
	| 'status'
	| 'summary'
	| 'facts'
	| 'body'
	| 'budget'
	| 'rounds'
	| 'from'
	| 'updated'
	| 'closed'
	| 'handed'
> & { run?: { started: string } };

// The one block every task opens with: its status, one sentence, label/value lines. The runs it had
// and a limit it hit are lines like any other; a budget nobody hit is never shown.
export const describeStatusBlock = (task: TaskStory, now: number): StatusBlock => {
	const updated = ageSince(task.updated, now);
	const limit = describeLimitHit(task);
	const runs = task.rounds.count;
	const started = task.run ? ageSince(task.run.started, now) : null;
	const extra: TaskFact[] = [
		...(runs > 0
			? [
					{
						label: 'Runs',
						value: `${countOf(runs, 'run')}${started ? ` · this one started ${started} ago` : ''}`,
					},
				]
			: []),
		...(limit ? [{ label: 'Stopped', value: `It ${limit}` }] : []),
		...(task.handed ? [{ label: 'Handed', value: 'To the main session' }] : []),
		...(task.from ? [{ label: 'From', value: task.from }] : []),
	];
	const body = task.body?.trim() || null;

	return {
		dot: taskDotOf(task),
		label: task.closed ? 'Closed' : task.handed ? 'Handed over' : TASK_STATUS_LABELS[task.status],
		note: updated ? `updated ${updated} ago` : null,
		sentence: task.summary?.trim() || null,
		facts: [...(task.facts ?? []), ...extra],
		// Once the task speaks for itself, its brief is in its first message.
		body: task.summary || runs > 0 ? null : body,
	};
};

export type TaskActionKind = 'start' | 'stop' | 'hand' | 'close' | 'reopen';

export interface TaskActionButton {
	kind: TaskActionKind;
	label: string;
	isPrimary?: true;
}

const isRunning = (session: Session | undefined): boolean =>
	session?.status === 'running' || session?.status === 'starting' || session?.status === 'blocked';

// What a task's screen offers, for where it stands: a running one only stops; a closed one only
// reopens; a done one leads with handing it over.
export const listTaskActions = (
	task: TaskInfo,
	session: Session | undefined,
): TaskActionButton[] => {
	if (task.closed) {
		return [{ kind: 'reopen', label: 'Reopen' }];
	}

	if (isRunning(session)) {
		return [{ kind: 'stop', label: 'Stop' }];
	}

	const hasRun = task.rounds.count > 0 || task.status !== 'not_started';
	const hand: TaskActionButton[] =
		hasRun && !task.handed
			? [
					{
						kind: 'hand',
						label: 'Hand to the main session',
						...(task.status === 'done' ? { isPrimary: true as const } : {}),
					},
				]
			: [];
	const start: TaskActionButton = {
		kind: 'start',
		label: hasRun ? 'Continue' : 'Start',
		...(hasRun ? {} : { isPrimary: true as const }),
	};

	return [...hand, start, { kind: 'close', label: 'Close' }];
};

// A sidebar row's own controls, shown on hover or focus (a phone's ⋯ sheet lists the same): what each
// status allows, without the session the task's screen reads. A handed task is not handed twice.
export type TaskRowIcon = 'play' | 'stop' | 'hand' | 'close' | 'reopen';

export interface TaskRowAction {
	action: TaskActionKind;
	label: string;
	icon: TaskRowIcon;
	// Asked before it runs: what it does to the task's work.
	confirm?: string;
}

export const describeCloseConfirm = (task: Pick<TaskInfo, 'n'>): string =>
	`Close #${task.n}? Its copy of the repos goes to the trash; its branch is kept if it isn't merged.`;

export const taskRowActions = (task: TaskInfo): TaskRowAction[] => {
	if (task.closed) {
		return [{ action: 'reopen', label: 'Reopen', icon: 'reopen' }];
	}

	return [
		...(task.status === 'not_started'
			? [{ action: 'start' as const, label: 'Start', icon: 'play' as const }]
			: []),
		...(task.status === 'working'
			? [{ action: 'stop' as const, label: 'Stop', icon: 'stop' as const }]
			: []),
		...(task.handed
			? []
			: [
					{
						action: 'hand' as const,
						label: 'Hand over to the main session',
						icon: 'hand' as const,
					},
				]),
		{ action: 'close', label: 'Close', icon: 'close', confirm: describeCloseConfirm(task) },
	];
};

// The task action a button sends.
export const toTaskAction = (kind: TaskActionKind, ref: string) => {
	switch (kind) {
		case 'start':
			return { type: 'task_start' as const, ref };
		case 'stop':
			return { type: 'task_stop' as const, ref };
		case 'hand':
			return { type: 'task_hand' as const, ref };
		case 'close':
			return { type: 'task_close' as const, ref };
		case 'reopen':
			return { type: 'task_reopen' as const, ref };
	}
};

// Up one level: a task goes back to its workstream's main session, anything else as before.
export const readParentView = (state: State): View => {
	const { view } = state;

	if (view.kind === 'session' && isTaskRef(view.ref)) {
		return { kind: 'session', ref: baseRef(view.ref), from: 'active' };
	}

	return parentView(state);
};

// Where a tool runs when its chooser opens: where it ran last, so Enter repeats it.
export const readToolWhere = (tool: Pick<ToolInfo, 'last'>): ToolWhere => tool.last ?? 'main';

// A workstream's name as the top bar shows it: its own name, its project quieter beside it. A name
// the developer chose stands alone.
export const readTabParts = (
	state: State,
	ref: string,
): { name: string; project: string | null } => {
	if (state.names[ref]) {
		return { name: state.names[ref], project: null };
	}

	const { workspace, worktree } = splitRef(ref);

	return worktree && !isChatRef(ref)
		? { name: worktree, project: workspace }
		: { name: readSessionLabel(state, ref), project: null };
};

export interface HomeWorkstream {
	ref: string;
	name: string;
	isActive: boolean;
	openTasks: number;
	doneTasks: number;
	needsYou: number;
}

export interface HomeProject {
	name: string;
	workstreams: HomeWorkstream[];
}

const toHomeWorkstream = (state: State, ref: string): HomeWorkstream => {
	const { open } = listWorkstreamTasks(state, ref);

	return {
		ref,
		name: readTabParts(state, ref).name,
		isActive: isActive(state, ref),
		openTasks: open.length,
		doneTasks: open.filter((task) => task.status === 'done').length,
		needsYou: open.filter(isTaskNeedingYou).length,
	};
};

// Home's list: every workstream crew has, under its project, in the page's order; plain sessions
// (chat/…) under their own heading last. Never a task or the setup session.
export const listHomeProjects = (state: State): HomeProject[] => {
	const projects = new Map<string, HomeWorkstream[]>();

	for (const ref of state.order) {
		if (isSetupRef(ref) || isTaskRef(ref) || !state.sessions[ref]) {
			continue;
		}

		const project = isChatRef(ref) ? '' : splitRef(ref).workspace;
		projects.set(project, [...(projects.get(project) ?? []), toHomeWorkstream(state, ref)]);
	}

	const named = [...projects.entries()].filter(([name]) => name !== '');
	const plain = projects.get('') ?? [];

	return [
		...named.map(([name, workstreams]) => ({ name, workstreams })),
		...(plain.length ? [{ name: '', workstreams: plain }] : []),
	];
};

export interface HomeGroup {
	group: SessionGroup;
	// Its members present now, in the bar's order.
	workstreams: HomeWorkstream[];
}

export interface HomeSections {
	groups: HomeGroup[];
	// Every other workstream, under its project.
	projects: HomeProject[];
}

// Home's lists: each group the bar draws, in the bar's order, then every other workstream under its
// project. A workstream is listed once; a group the bar draws as a plain tab (one member here) is no
// section.
export const listHomeSections = (state: State): HomeSections => {
	const groups = layoutBar(state).flatMap((item) =>
		item.kind === 'group'
			? [
					{
						group: item.group,
						// A group spans projects: each row says whose it is, as its tab does.
						workstreams: item.refs.map((ref) => ({
							...toHomeWorkstream(state, ref),
							name: readSessionLabel(state, ref),
						})),
					},
				]
			: [],
	);
	const grouped = new Set(groups.flatMap((section) => section.workstreams.map((row) => row.ref)));
	const projects = listHomeProjects(state)
		.map((project) => ({
			...project,
			workstreams: project.workstreams.filter((row) => !grouped.has(row.ref)),
		}))
		.filter((project) => project.workstreams.length > 0);

	return { groups, projects };
};

// The task counts a workstream's Home row ends with.
export const describeTaskCounts = (row: HomeWorkstream): string => {
	if (row.openTasks === 0) {
		return 'No tasks';
	}

	const lead = [
		row.needsYou ? `${row.needsYou} need${row.needsYou === 1 ? 's' : ''} you` : '',
		row.doneTasks ? `${row.doneTasks} done` : '',
	].filter(Boolean);

	return [...lead, countOf(row.openTasks, 'task')].join(' · ');
};

// Tasks across every workstream that wait on the developer: done (ready to hand over) or needing
// them, newest first; one already handed over waits on no one. What Home's side list shows.
export const listTasksWaitingOnYou = (state: State): { ref: string; task: TaskInfo }[] =>
	Object.entries(state.tasks)
		.flatMap(([workstream, tasks]) =>
			tasks
				.filter(
					(task) =>
						!task.closed && !task.handed && (task.status === 'done' || task.status === 'needs_you'),
				)
				.map((task) => ({ ref: toTaskRef(workstream, task.n), task })),
		)
		.filter(({ ref }) => Boolean(state.sessions[ref]))
		.sort((a, b) => Date.parse(b.task.updated) - Date.parse(a.task.updated));

// The main session's row in the sidebar, in the same words as a task's: what it is doing, or why it
// is not.
export const describeMainRow = (state: State, session: Session, badge: Badge): string => {
	if (badge.isAlarm) {
		return `Needs you · ${badge.label}`;
	}

	if (session.status === 'running' || session.status === 'starting' || badge.dot === 'running') {
		const work = readWorkLabel(session);

		return work ? `Working · ${work}` : 'Working';
	}

	if (session.status === 'stopped') {
		return session.error
			? 'Stopped unexpectedly'
			: isActive(state, session.ref)
				? 'Ready'
				: 'Not active';
	}

	return 'Idle';
};

// What a workstream's main session is doing, in one line: what it asks, what it works on, its last
// words, or that it is not active.
export const describeNow = (state: State, ref: string): string => {
	const session = state.sessions[ref];

	if (!session) {
		return '';
	}

	const isOn = isActive(state, ref);

	if (!isOn) {
		return 'Not active';
	}

	if (session.status === 'stopped' && session.error) {
		return 'Claude stopped unexpectedly · nothing you said was lost';
	}

	const ask = state.asks.find((candidate) => candidate.ref === ref);

	if (ask?.kind === 'question') {
		return `Asks: ${ask.questions[0]?.question ?? ''}`;
	}

	if (session.needsUser) {
		return session.needsUser.text;
	}

	if (session.status === 'running') {
		return readWorkLabel(session) ?? 'Working';
	}

	return readLastLine(session, readSessionLabel(state, ref), isOn) || 'Ready. Nothing sent yet.';
};

// The lead under Home's title: how much there is, and what waits.
export const describeHomeLead = (state: State): string => {
	const projects = listHomeProjects(state);
	const named = projects.filter((project) => project.name !== '');
	// Plain sessions are no project's workstreams: counted apart, as the machine card does.
	const workstreams = named.reduce((sum, project) => sum + project.workstreams.length, 0);
	const plain = projects.find((project) => project.name === '')?.workstreams.length ?? 0;

	if (workstreams === 0 && plain === 0) {
		return 'No workstreams yet.';
	}

	const waiting = listWaitingRefs(state).length + listTasksWaitingOnYou(state).length;
	const counted = [
		workstreams
			? `${countOf(workstreams, 'workstream')} in ${countOf(named.length, 'project')}`
			: '',
		plain ? countOf(plain, 'plain session') : '',
	]
		.filter(Boolean)
		.join(', and ');

	return [
		`${counted}.`,
		waiting === 0
			? ''
			: waiting === 1
				? 'One thing waits on you.'
				: `${waiting} things wait on you.`,
	]
		.filter(Boolean)
		.join(' ');
};
