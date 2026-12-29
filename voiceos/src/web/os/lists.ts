// The lists the big card can show, pure: every task, and the sessions as Chat groups them.
import type {
	ApiAsk,
	ApiDenial,
	ApiGroup,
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
	// One of Chat's groups.
	groupId?: string;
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
	groups: ApiGroup[];
	// Every active session in the developer's order (the bar's).
	active: string[];
}

export interface SessionsQuery {
	// A group's id or name, as said: only that group.
	group?: string;
	// The inactive sessions too, by machine.
	all?: boolean;
}

export interface SessionsListing {
	groups: ListGroup[];
	// Chat's groups shown now, in order: what voice may name.
	named: { id: string; name: string }[];
	active: number;
	// Every workstream and plain session, active or not: what "Show all" reveals.
	total: number;
	isShowingAll: boolean;
	// The group asked for, when it is one.
	only: { id: string; name: string } | null;
	// A group asked for that is none of them, as said.
	missing: string | null;
}

export const OTHER_HEAD = 'Other';

// A group as Chat names it; a group always has a name there, this is only the guard.
export const groupTitle = (group: ApiGroup): string => group.name || 'Group';

const normalName = (text: string): string =>
	text
		.toLowerCase()
		.replace(/\b(the|my|group|sessions?)\b/g, ' ')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();

// The group a request names: its id, else its name said loosely ("the work group", "my Work sessions").
export const findGroupNamed = (groups: ApiGroup[], said: string): ApiGroup | null => {
	const wanted = normalName(said);

	if (!wanted) {
		return null;
	}

	return (
		groups.find((group) => group.id === said.trim()) ??
		groups.find((group) => normalName(groupTitle(group)) === wanted) ??
		groups.find((group) => normalName(groupTitle(group)).includes(wanted)) ??
		null
	);
};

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
		// The row says only that it needs you; its rail entry says what for.
		state: look.tone === 'needs' ? 'Needs you' : look.state,
		action: canActivate(session) ? 'activate' : 'open',
		screen: { kind: 'session', ref: session.ref },
		...(offline ? { isOffline: true } : {}),
	};
};

// The inactive ones, each machine's, this Mac first: as the list was before groups.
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

// The Crew session, then the active sessions, Chat's groups first in the bar's order, then those in no
// group under Other; the inactive ones only when asked for all. A group named alone shows only that group.
export const groupSessions = (
	params: SessionsParams,
	{ group: said, all = false }: SessionsQuery = {},
): SessionsListing => {
	const listed = params.sessions.filter(isManaged);

	const order = (ref: string): number => {
		const at = params.active.indexOf(ref);

		return at === -1 ? params.active.length : at;
	};

	const active = listed
		.filter((session) => session.isActive)
		.sort((left, right) => order(left.ref) - order(right.ref));
	const byRef = new Map(active.map((session) => [session.ref, session]));
	const toRows = (refs: string[]): ListRow[] =>
		refs.flatMap((ref) => {
			const session = byRef.get(ref);

			return session ? [toSessionRow(params, session)] : [];
		});
	const named = params.groups
		.map((group) => ({ group, rows: toRows(group.members) }))
		.filter(({ rows }) => rows.length > 0);
	const grouped = new Set(named.flatMap(({ group }) => group.members));
	const others = toRows(active.map((session) => session.ref).filter((ref) => !grouped.has(ref)));
	const only = said
		? findGroupNamed(
				named.map(({ group }) => group),
				said,
			)
		: null;
	const base = {
		named: named.map(({ group }) => ({ id: group.id, name: groupTitle(group) })),
		active: active.length,
		total: listed.length,
		missing: said && !only ? said : null,
	};

	if (only) {
		return {
			...base,
			groups: named
				.filter(({ group }) => group.id === only.id)
				.map(({ group, rows }) => ({ head: groupTitle(group), groupId: group.id, rows })),
			isShowingAll: false,
			only: { id: only.id, name: groupTitle(only) },
		};
	}

	const crew = params.sessions.filter((session) => session.kind === 'setup');
	const sections: ListGroup[] = [
		{
			head: CREW_LABEL,
			isCrew: true as const,
			rows: crew.map((session) => toSessionRow(params, session)),
		},
		...named.map(({ group, rows }) => ({ head: groupTitle(group), groupId: group.id, rows })),
		// With no group, Other would set them apart from nothing: they are simply the active ones.
		{ head: named.length > 0 ? OTHER_HEAD : 'Active', rows: others },
	].filter((section) => section.rows.length > 0);

	return {
		...base,
		groups: all ? [...sections, ...inactiveByMachine(params)] : sections,
		isShowingAll: all,
		only: null,
	};
};
