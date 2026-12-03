// What the Voice OS tab says about the chat API's data, pure: a session's colour and state line, what
// needs the developer, the lists the big card can show, and the line under a working stream.
import type {
	ApiAsk,
	ApiDenial,
	ApiMachine,
	ApiSession,
	ApiSessionSummary,
	ApiTask,
	ApiWorkstream,
} from '../../api/schema.js';
import { baseRef, taskNumberOf, toLocalRef } from '../../shared/machine-ref.js';
import { TASK_STATUS_LABELS } from '../../shared/tasks.js';
import type { Screen, Side } from './nav.js';

// One colour, one meaning: red needs you, amber at work, green ready or done, grey off.
export type Tone = 'needs' | 'running' | 'good' | 'off';

export const LOCAL_TITLE = 'This Mac';

export const machineTitle = (machines: ApiMachine[], id: string | null): string =>
	id === null ? LOCAL_TITLE : (machines.find((machine) => machine.id === id)?.name ?? id);

// This Mac is always in reach; another machine only while connected.
export const isOffline = (machines: ApiMachine[], id: string | null): boolean =>
	id !== null && machines.find((machine) => machine.id === id)?.status !== 'connected';

export const ASK_KIND_WORDS: Record<ApiAsk['kind'], string> = {
	permission: 'permission',
	question: 'question',
	plan: 'plan',
	command: 'confirm',
	redirect: 'switch',
	secret: 'secret',
};

export interface SessionLook {
	tone: Tone;
	// "Needs you · permission", "Working", "Idle", "Inactive", "Offline".
	state: string;
}

interface LookParams {
	session: ApiSessionSummary;
	denials: number;
	asks: ApiAsk[];
	isOffline: boolean;
}

export const lookOfSession = ({ session, denials, asks, isOffline }: LookParams): SessionLook => {
	const ask = asks.find(
		(each) => each.ref === session.ref || (each.kind === 'secret' && each.to === session.ref),
	);

	if (ask) {
		return { tone: 'needs', state: `Needs you · ${ASK_KIND_WORDS[ask.kind]}` };
	}

	if (denials > 0) {
		return { tone: 'needs', state: 'Needs you · blocked call' };
	}

	if (session.status === 'blocked' || session.needsUser) {
		return { tone: 'needs', state: 'Needs you' };
	}

	if (isOffline) {
		return { tone: 'off', state: 'Offline' };
	}

	if (session.status === 'running' || session.status === 'starting') {
		return { tone: 'running', state: session.status === 'starting' ? 'Starting' : 'Working' };
	}

	if (session.kind !== 'task' && !session.isActive) {
		return { tone: 'off', state: 'Inactive' };
	}

	return session.status === 'stopped'
		? { tone: 'off', state: 'Stopped' }
		: { tone: 'good', state: 'Idle' };
};

export const toneOfTask = (task: ApiTask): Tone => {
	if (task.status === 'needs_you') {
		return 'needs';
	}

	if (task.isRunning || task.status === 'working') {
		return 'running';
	}

	return task.status === 'done' || task.isClosed ? 'good' : 'off';
};

export const stateOfTask = (task: ApiTask): string => {
	if (task.isHanded) {
		return 'Handed over';
	}

	if (task.isClosed) {
		return 'Closed';
	}

	return task.isRunning && task.status !== 'needs_you'
		? 'Working'
		: TASK_STATUS_LABELS[task.status];
};

// The line under a screen's title.
export const describeSessionSub = (session: ApiSessionSummary, machines: ApiMachine[]): string => {
	const where = machineTitle(machines, session.machine);
	const offline = isOffline(machines, session.machine) ? `${where} is offline` : where;
	const branch = session.branch ? `branch ${session.branch}` : '';

	if (session.kind === 'task') {
		return [`task #${taskNumberOf(session.ref) ?? ''} of ${session.workstream}`, offline, branch]
			.filter(Boolean)
			.join(' · ');
	}

	const kind =
		session.kind === 'chat' ? 'plain session' : session.kind === 'setup' ? 'setup' : 'main session';

	return [kind, offline, branch].filter(Boolean).join(' · ');
};

export const titleOfTask = (tasks: ApiTask[], ref: string): string | null =>
	tasks.find((task) => task.ref === ref)?.title ?? null;

export const screenTitle = (
	screen: Screen,
	sessions: ApiSessionSummary[],
	tasks: ApiTask[],
): string => {
	if (screen.kind === 'list') {
		return screen.list === 'tasks' ? 'All tasks' : 'Sessions';
	}

	return (
		titleOfTask(tasks, screen.ref) ??
		sessions.find((session) => session.ref === screen.ref)?.label ??
		screen.ref
	);
};

const clip = (text: string, max: number): string =>
	text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

// One line naming what an ask wants, for Needs you and a miniature.
export const askTitle = (ask: ApiAsk): string => {
	switch (ask.kind) {
		case 'permission':
			// Its summary starts with the verb: "run git push" asks "Run git push?".
			return clip(`${ask.summary.charAt(0).toUpperCase()}${ask.summary.slice(1)}?`, 80);
		case 'question':
			return clip(
				ask.questions.find((each) => !(each.question in ask.answers))?.question ?? 'A question',
				80,
			);
		case 'plan':
			return 'Approve the plan?';
		case 'command':
			return ask.command === 'clear' ? 'Clear the conversation?' : 'Compact the conversation?';
		case 'redirect':
			return 'Stop and switch to this?';
		case 'secret':
			return `Copy ${ask.what} to ${ask.fromLabel}?`;
	}
};

export interface NeedRow {
	id: string;
	title: string;
	sub: string;
	at: number;
	screen: Screen;
	side?: Side;
}

interface NeedsParams {
	asks: ApiAsk[];
	denials: ApiDenial[];
	sessions: ApiSessionSummary[];
	workstreams: ApiWorkstream[];
	tasks: ApiTask[];
}

// A task by its workstream and number, as crew names it; a session by its label.
const labelOf = (sessions: ApiSessionSummary[], ref: string): string => {
	const n = taskNumberOf(ref);
	const base = baseRef(ref);
	const label = sessions.find((session) => session.ref === base)?.label ?? base;

	return n === null ? label : `${label}#${n}`;
};

// Everything waiting on the developer, oldest first: asks, blocked calls, servers that died, tasks
// that say they need you. A secret is answered where it is held.
export const listNeeds = ({
	asks,
	denials,
	sessions,
	workstreams,
	tasks,
}: NeedsParams): NeedRow[] => {
	const fromAsks = asks.map((ask): NeedRow => {
		const ref = ask.kind === 'secret' ? ask.to : ask.ref;

		return {
			id: `ask:${ask.id}`,
			title: askTitle(ask),
			sub: `${labelOf(sessions, ref)} · ${ASK_KIND_WORDS[ask.kind]}`,
			at: ask.at,
			screen: { kind: 'session', ref },
		};
	});
	const fromDenials = denials.map(
		(denial): NeedRow => ({
			id: `denial:${denial.id}`,
			title: clip(`${denial.summary} was blocked`, 80),
			sub: `${labelOf(sessions, denial.ref)} · blocked call`,
			at: denial.at,
			screen: { kind: 'session', ref: denial.ref },
		}),
	);
	const fromServers = workstreams.flatMap((workstream) =>
		workstream.servers
			.filter((server) => server.state === 'died' || server.state === 'not listening')
			.map(
				(server): NeedRow => ({
					id: `server:${workstream.ref}:${server.name}`,
					title: clip(
						`${server.name} ${server.state}${server.detail ? ` · ${server.detail}` : ''}`,
						80,
					),
					sub: `${workstream.label} · dev server`,
					at: Number.MAX_SAFE_INTEGER,
					screen: { kind: 'session', ref: workstream.ref },
					side: { kind: 'servers' },
				}),
			),
	);
	const asked = new Set(
		fromAsks.map((row) => (row.screen.kind === 'session' ? row.screen.ref : '')),
	);
	const fromTasks = tasks
		.filter((task) => task.status === 'needs_you' && !task.isClosed && !asked.has(task.ref))
		.map(
			(task): NeedRow => ({
				id: `task:${task.ref}`,
				title: task.summary ? clip(task.summary, 80) : task.title,
				sub: `${task.workstream}#${task.n} · task`,
				at: Date.parse(task.updated) || 0,
				screen: { kind: 'session', ref: task.ref },
			}),
		);

	return [...fromAsks, ...fromDenials, ...fromTasks, ...fromServers].sort((a, b) => a.at - b.at);
};

export interface ListRow {
	id: string;
	title: string;
	sub: string;
	tone: Tone;
	state: string;
	action: 'open' | 'start' | 'activate';
	screen: Screen;
}

export interface ListGroup {
	head: string;
	// A machine's group: it is out of reach.
	isOffline?: boolean;
	rows: ListRow[];
}

const taskRow = (task: ApiTask, machines: ApiMachine[]): ListRow => ({
	id: task.ref,
	title: task.title,
	sub: [
		`${toLocalRef(task.workstream)}#${task.n}`,
		task.machine ? machineTitle(machines, task.machine) : '',
		task.summary ? clip(task.summary, 70) : '',
	]
		.filter(Boolean)
		.join(' · '),
	tone: toneOfTask(task),
	state: stateOfTask(task),
	action: task.status === 'not_started' && !task.isRunning ? 'start' : 'open',
	screen: { kind: 'session', ref: task.ref },
});

const newestFirst = (a: ApiTask, b: ApiTask): number =>
	(Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0);

// Every workstream's tasks: what needs you, then what is at work or done, then what waits to start.
export const groupTasks = (tasks: ApiTask[], machines: ApiMachine[] = []): ListGroup[] => {
	const sorted = [...tasks].sort(newestFirst);
	const toRow = (task: ApiTask) => taskRow(task, machines);
	const groups: ListGroup[] = [
		{ head: 'needs you', rows: sorted.filter((task) => toneOfTask(task) === 'needs').map(toRow) },
		{
			head: 'working and done',
			rows: sorted
				.filter((task) => toneOfTask(task) === 'running' || toneOfTask(task) === 'good')
				.map(toRow),
		},
		{
			head: 'not started',
			rows: sorted.filter((task) => toneOfTask(task) === 'off').map(toRow),
		},
	];

	return groups.filter((group) => group.rows.length > 0);
};

interface GroupSessionsParams {
	sessions: ApiSessionSummary[];
	machines: ApiMachine[];
	asks: ApiAsk[];
	denials: ApiDenial[];
}

// Each machine's workstreams and plain sessions, this Mac first; tasks are in All tasks.
export const groupSessions = ({
	sessions,
	machines,
	asks,
	denials,
}: GroupSessionsParams): ListGroup[] => {
	const ids: (string | null)[] = [null, ...machines.map((machine) => machine.id)];

	return ids
		.map((id): ListGroup => {
			const offline = isOffline(machines, id);
			const rows = sessions
				.filter(
					(session) =>
						session.machine === id && (session.kind === 'main' || session.kind === 'chat'),
				)
				.map((session): ListRow => {
					const look = lookOfSession({
						session,
						asks,
						denials: denials.filter((denial) => denial.ref === session.ref).length,
						isOffline: offline,
					});

					return {
						id: session.ref,
						title: session.label,
						sub: [
							session.kind === 'chat' ? 'plain session' : 'main session',
							session.isActive ? '' : 'inactive',
						]
							.filter(Boolean)
							.join(' · '),
						tone: look.tone,
						state: look.state,
						action: session.isActive ? 'open' : 'activate',
						screen: { kind: 'session', ref: session.ref },
					};
				});

			return { head: machineTitle(machines, id), ...(offline ? { isOffline: true } : {}), rows };
		})
		.filter((group) => group.rows.length > 0);
};

// Where the tab opens: the oldest thing that needs you, else the first active workstream, else the
// list of sessions.
export const pickStart = (needs: NeedRow[], sessions: ApiSessionSummary[]): Screen => {
	const first = needs[0];

	if (first) {
		return first.screen;
	}

	const active = sessions.find((session) => session.kind === 'main' && session.isActive);

	return active ? { kind: 'session', ref: active.ref } : { kind: 'list', list: 'sessions' };
};

export type ApiWorking =
	| { kind: 'thinking'; since: number | null }
	| { kind: 'tool'; itemId: string; since: number }
	| { kind: 'waiting' }
	| null;

// Where a running turn shows it is at work, as the page's stream shows it: a tool call on its own
// line, the reply arriving with its caret, quiet thinking and waiting on you at the foot.
export const readApiWorking = (session: ApiSession): ApiWorking => {
	if (session.status === 'blocked' || session.asks.length > 0) {
		return { kind: 'waiting' };
	}

	if (session.status !== 'running' || session.compactingSince !== null || session.draft) {
		return null;
	}

	const items = session.stream.items;
	const last = items.at(-1);

	if (last?.kind === 'tool') {
		return { kind: 'tool', itemId: last.id, since: last.at };
	}

	const asked = [...items].reverse().find((item) => item.kind === 'user');

	return { kind: 'thinking', since: asked?.at ?? null };
};

export interface MiniLine {
	text: string;
	kind: 'user' | 'text' | 'tool';
}

// A miniature's last few lines: what was said and done, never diffs or results.
export const miniLines = (session: ApiSession | null, max = 4): MiniLine[] =>
	(session?.stream.items ?? [])
		.flatMap((item): MiniLine[] => {
			switch (item.kind) {
				case 'user':
					return [{ kind: 'user', text: `› ${clip(item.text, 60)}` }];
				case 'text':
				case 'notice':
					return [{ kind: 'text', text: clip(item.text.replace(/\s+/g, ' '), 90) }];
				case 'tool':
					return [{ kind: 'tool', text: `▸ ${clip(item.summary, 60)}` }];
				default:
					return [];
			}
		})
		.slice(-max);

// A task's workstream, or the session's own.
export const workstreamOf = (screen: Screen | null): string | null =>
	screen?.kind === 'session' ? baseRef(screen.ref) : null;
