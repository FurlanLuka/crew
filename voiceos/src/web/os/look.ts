// What the Voice OS tab says of one thing, pure: a session's or a task's colour and state line, the
// line under a title, an ask in a line, a server that failed, a miniature's last lines.
import type {
	ApiAsk,
	ApiDevServer,
	ApiMachine,
	ApiSession,
	ApiSessionSummary,
	ApiTask,
} from '../../api/schema.js';
import { taskNumberOf } from '../../shared/machine-ref.js';
import { TASK_STATUS_LABELS } from '../../shared/tasks.js';
import { describeConfirm } from '../prompts.js';
import type { Screen } from './nav.js';

// One colour, one meaning: red needs you, amber at work, green ready or done, grey off.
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

const titleOfTask = (tasks: ApiTask[], ref: string): string | null =>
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

export const clip = (text: string, max: number): string =>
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
			return describeConfirm(ask).title;
		case 'redirect':
			return 'Stop and switch to this?';
		case 'secret':
			return `Copy ${ask.what} to ${ask.fromLabel}?`;
	}
};

export interface MiniLine {
	text: string;
	// A row is a list's line, drawn as the list draws it: a filled bar.
	kind: 'user' | 'text' | 'tool' | 'row';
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

export const canActivate = (session: Pick<ApiSessionSummary, 'isActive' | 'kind'>): boolean =>
	!session.isActive && (session.kind === 'main' || session.kind === 'chat');

export const areServersRunning = (servers: { servers: ApiDevServer[] }): boolean =>
	servers.servers.length > 0;
