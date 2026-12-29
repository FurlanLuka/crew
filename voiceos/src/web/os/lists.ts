// The lists the big card can show, pure: every task, and the sessions.
import type {
	ApiAsk,
	ApiDenial,
	ApiMachine,
	ApiSessionSummary,
	ApiTask,
} from '../../api/schema.js';
import { toLocalRef } from '../../shared/machine-ref.js';
import { CREW_LABEL } from '../../shared/machines.js';
import { describeModel } from '../models.js';
import { isMeantToRun, isOffline } from '../../api/needs.js';
import {
	type Tone,
	canActivate,
	canStartTask,
	hasTaskRun,
	clip,
	describeKind,
	isManaged,
	lookOfSession,
	machineTitle,
	skipNote,
	stateOfTask,
	toneOfTask,
} from './look.js';
import type { SessionScreen } from './nav.js';

export interface ListRow {
	id: string;
	title: string;
	sub: string;
	tone: Tone;
	state: string;
	action: 'open' | 'start' | 'activate';
	screen: SessionScreen;
	// A task's: its own number, and where it is.
	task?: { n: number; workstream: string; hasRun: boolean; isRunning: boolean };
	// Its machine is out of reach.
	isOffline?: boolean;
}

export interface ListGroup {
	head: string;
	// A machine's group: it is out of reach.
	isOffline?: boolean;
	// The Crew session's: always there, so no list counts it.
	isCrew?: true;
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
	action: canStartTask(task) ? 'start' : 'open',
	task: {
		n: task.n,
		workstream: task.workstream,
		hasRun: hasTaskRun(task),
		isRunning: task.isRunning,
	},
	screen: { kind: 'session', ref: task.ref },
});

const newestFirst = (a: ApiTask, b: ApiTask): number =>
	(Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0);

// Every workstream's open tasks, as the Tasks card lists them (a closed one is crew's history): what
// needs you, then what is at work or done, then what was handed over, then what waits to start.
export const groupTasks = (tasks: ApiTask[], machines: ApiMachine[] = []): ListGroup[] => {
	const sorted = tasks.filter((task) => !task.isClosed).sort(newestFirst);
	const toRow = (task: ApiTask) => taskRow(task, machines);
	const handed = sorted.filter((task) => task.isHanded);
	const rest = sorted.filter((task) => !task.isHanded);
	const groups: ListGroup[] = [
		{ head: 'needs you', rows: rest.filter((task) => toneOfTask(task) === 'needs').map(toRow) },
		{
			head: 'working and done',
			rows: rest
				.filter((task) => toneOfTask(task) === 'running' || toneOfTask(task) === 'good')
				.map(toRow),
		},
		{ head: 'handed over', rows: handed.map(toRow) },
		{
			head: 'not started',
			rows: rest.filter((task) => toneOfTask(task) === 'off').map(toRow),
		},
	];

	return groups.filter((group) => group.rows.length > 0);
};

interface SessionsParams {
	sessions: ApiSessionSummary[];
	machines: ApiMachine[];
	asks: ApiAsk[];
	denials: ApiDenial[];
	// Every active session, in the order activated.
	active: string[];
}

export interface SessionsQuery {
	// The inactive sessions too, by machine.
	all?: boolean;
}

export interface SessionsListing {
	groups: ListGroup[];
	active: number;
	// Every workstream and plain session, active or not: what "Show all" reveals.
	total: number;
	isShowingAll: boolean;
}

const toSessionRow = (
	{ machines, asks, denials }: SessionsParams,
	session: ApiSessionSummary,
): ListRow => {
	const offline = isOffline(machines, session.machine);
	const look = lookOfSession({
		session,
		asks,
		denials: denials.filter((denial) => denial.ref === session.ref).length,
		isOffline: offline,
	});

	return {
		id: session.ref,
		title: session.label,
		// As the board says it: where it runs (another machine), what it is and its model; or only that
		// it is inactive.
		sub: isMeantToRun(session)
			? [
					session.machine === null ? '' : machineTitle(machines, session.machine),
					describeKind(session.kind),
					session.model ? describeModel(session.model) : '',
					skipNote(session),
				]
					.filter(Boolean)
					.join(' · ')
			: 'inactive',
		tone: look.tone,
		// The row says only that it needs you; the sidebar says what for.
		state: look.tone === 'needs' ? 'Needs you' : look.state,
		action: canActivate(session) ? 'activate' : 'open',
		screen: { kind: 'session', ref: session.ref },
		...(offline ? { isOffline: true } : {}),
	};
};

// The inactive ones, each machine's, this Mac first.
const inactiveByMachine = (params: SessionsParams): ListGroup[] => {
	const ids: (string | null)[] = [null, ...params.machines.map((machine) => machine.id)];

	return ids
		.map((id): ListGroup => {
			const offline = isOffline(params.machines, id);
			const rows = params.sessions
				.filter((session) => session.machine === id && isManaged(session) && !session.isActive)
				.map((session) => toSessionRow(params, session));

			return {
				head: `${machineTitle(params.machines, id)} · inactive`,
				...(offline ? { isOffline: true } : {}),
				rows,
			};
		})
		.filter((group) => group.rows.length > 0);
};

// The active ones in the order they were activated, which nothing said or done in them changes.
export const inActiveOrder = (
	sessions: ApiSessionSummary[],
	active: string[],
): ApiSessionSummary[] =>
	active.flatMap((ref) => {
		const session = sessions.find((each) => each.ref === ref);

		return session && isManaged(session) ? [session] : [];
	});

// The Crew session, then the active sessions; the inactive ones only when asked for all.
export const listSessions = (
	params: SessionsParams,
	{ all = false }: SessionsQuery = {},
): SessionsListing => {
	const active = inActiveOrder(params.sessions, params.active);
	const crew = params.sessions.filter((session) => session.kind === 'setup');
	const sections: ListGroup[] = [
		{
			head: CREW_LABEL,
			isCrew: true as const,
			rows: crew.map((session) => toSessionRow(params, session)),
		},
		{ head: 'Active', rows: active.map((session) => toSessionRow(params, session)) },
	].filter((section) => section.rows.length > 0);

	return {
		groups: all ? [...sections, ...inactiveByMachine(params)] : sections,
		active: active.length,
		total: params.sessions.filter(isManaged).length,
		isShowingAll: all,
	};
};
