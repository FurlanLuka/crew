// What Chat says of one thing, pure: a session's or a task's colour and state line, the
// line under a title, an ask in a line, a server that failed, a rail entry's last line.
import type {
	ApiAsk,
	ApiDevServer,
	ApiMachine,
	ApiSession,
	ApiSessionSummary,
	ApiStreamItem,
	ApiTask,
} from '../../api/schema.js';
import { taskNumberOf } from '../../shared/machine-ref.js';
import { TASK_STATUS_LABELS } from '../../shared/tasks.js';
import { describeConfirm } from '../prompts.js';
import type { Screen } from './nav.js';

// One colour, one meaning: blue needs you (your turn, never an alarm), amber at work, green ready or
// done, grey off or handed over. Red is only a failure (a dead server, a lost connection), never a
// tone a session or a task takes.
export type Tone = 'needs' | 'running' | 'good' | 'off';

const LOCAL_TITLE = 'This Mac';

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

// Its Claude should be running: an active session, a task's, and Crew. Any other is stopped on purpose.
export const isMeantToRun = (session: Pick<ApiSessionSummary, 'kind' | 'isActive'>): boolean =>
	session.isActive || session.kind === 'task' || session.kind === 'setup';

// Why its Claude stopped by itself, while it should be running; null when it did not. An inactive session
// is stopped on purpose.
export const crashOf = (
	session: Pick<ApiSessionSummary, 'kind' | 'isActive' | 'status' | 'error'>,
): string | null => (session.status === 'stopped' && isMeantToRun(session) ? session.error : null);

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

	if (!isOffline && crashOf(session) !== null) {
		return { tone: 'needs', state: 'Claude stopped' };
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

	if (!isMeantToRun(session)) {
		return { tone: 'off', state: 'Inactive' };
	}

	return session.status === 'stopped'
		? { tone: 'off', state: 'Stopped' }
		: { tone: 'good', state: 'Idle' };
};

// A task handed over is the main session's work now: it waits on no one here.
export const isTaskNeedingYou = (task: ApiTask): boolean =>
	!task.isClosed && !task.isHanded && task.status === 'needs_you';

export const toneOfTask = (task: ApiTask): Tone => {
	if (task.isHanded && !task.isClosed) {
		return 'off';
	}

	if (isTaskNeedingYou(task)) {
		return 'needs';
	}

	if (task.isRunning || task.status === 'working') {
		return 'running';
	}

	return task.status === 'done' || task.isClosed ? 'good' : 'off';
};

export const stateOfTask = (task: ApiTask): string => {
	if (task.isClosed) {
		return 'Closed';
	}

	if (task.isHanded) {
		return 'Handed over';
	}

	return task.isRunning && task.status !== 'needs_you'
		? 'Working'
		: TASK_STATUS_LABELS[task.status];
};

// What a session is, in the board's words.
export const describeKind = (kind: ApiSessionSummary['kind']): string => {
	switch (kind) {
		case 'chat':
			return 'plain session';
		case 'setup':
			return 'always here · every machine';
		case 'task':
			return 'task';
		default:
			return 'main session';
	}
};

// The line under a screen's title.
export const describeSessionSub = (session: ApiSessionSummary, machines: ApiMachine[]): string => {
	if (session.kind === 'setup') {
		return describeKind(session.kind);
	}

	const where = machineTitle(machines, session.machine);
	const offline = isOffline(machines, session.machine) ? `${where} is offline` : where;
	const branch = session.branch ? `branch ${session.branch}` : '';

	if (session.kind === 'task') {
		return [`task #${taskNumberOf(session.ref) ?? ''} of ${session.workstream}`, offline, branch]
			.filter(Boolean)
			.join(' · ');
	}

	return [describeKind(session.kind), offline, branch].filter(Boolean).join(' · ');
};

const titleOfTask = (tasks: ApiTask[], ref: string): string | null =>
	tasks.find((task) => task.ref === ref)?.title ?? null;

// Settings and crew's own pages park with their panes' titles.
export const screenTitle = (
	screen: Exclude<Screen, { kind: 'settings' | 'page' }>,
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

export const clip = (text: string, max: number): string =>
	text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

// One line naming what an ask wants, for Needs you and the rail.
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
			return describeConfirm(ask).title;
		case 'redirect':
			return 'Stop and switch to this?';
		case 'secret':
			return `Copy ${ask.what} to ${ask.fromLabel}?`;
	}
};

// The latest narration, on one line: the reply still arriving, else the last thing the session said.
export const latestLine = (session: ApiSession | null): string | null => {
	const draft = session?.draft.trim();

	if (draft) {
		return oneLine(draft);
	}

	const said = session?.stream.items.findLast(
		(item): item is Extract<ApiStreamItem, { kind: 'text' }> =>
			item.kind === 'text' && item.text.trim() !== '',
	);

	return said ? oneLine(said.text) : null;
};

// A rail entry's third line: what it waits on when it needs you, else what it last said.
// A session that checks nothing says so wherever it is listed, not only on its own card.
export const skipNote = (session: Pick<ApiSessionSummary, 'mode'>): string =>
	session.mode === 'skip' ? 'skips permissions' : '';

export const subLineOf = (session: ApiSession | null): string | null => {
	const ask = session?.asks[0];
	const denial = session?.denials[0];

	if (ask) {
		return askTitle(ask);
	}

	if (denial) {
		return `A call was blocked: ${oneLine(denial.summary)}`;
	}

	return latestLine(session);
};

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

// Died, or runs without listening where a binding points: the servers card, Needs you and the
// session's Dev servers dot all read it the same.
export const isServerFailing = (server: ApiDevServer): boolean =>
	server.state === 'died' || server.state === 'not listening';

// The predicates the actions and the cards share, so a button shows exactly when its action is
// offered.
export const isWorking = (session: Pick<ApiSessionSummary, 'status'>): boolean =>
	session.status === 'running' || session.status === 'blocked';

export const canStartTask = (task: ApiTask): boolean =>
	!task.isClosed && task.status === 'not_started' && !task.isRunning;

// One reopened has its conversation: it waits for words rather than starting over.
export const hasTaskRun = (task: ApiTask): boolean => task.rounds.count > 0;

export const startLabelOf = (task: ApiTask): string => (hasTaskRun(task) ? 'Continue' : 'Start');

// One that has done something, and is not the main session's already.
export const canHandTask = (task: ApiTask): boolean =>
	!task.isClosed && !task.isHanded && (hasTaskRun(task) || task.status !== 'not_started');

// One the developer keeps in the active set: a workstream's or a plain one, never a task or setup.
export const isManaged = (session: Pick<ApiSessionSummary, 'kind'>): boolean =>
	session.kind === 'main' || session.kind === 'chat';

export const canActivate = (session: Pick<ApiSessionSummary, 'isActive' | 'kind'>): boolean =>
	!session.isActive && isManaged(session);

export const areServersRunning = (servers: { servers: ApiDevServer[] }): boolean =>
	servers.servers.length > 0;
