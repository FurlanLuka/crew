// The lists the big card can show, pure: every task and every machine's sessions.
import type {
	ApiAsk,
	ApiDenial,
	ApiMachine,
	ApiSessionSummary,
	ApiTask,
} from '../../api/schema.js';
import { toLocalRef } from '../../shared/machine-ref.js';
import { describeModel } from '../models.js';
import {
	type Tone,
	clip,
	isOffline,
	lookOfSession,
	machineTitle,
	stateOfTask,
	toneOfTask,
} from './look.js';
import type { Screen, SessionScreen } from './nav.js';
import type { NeedRow } from './needs.js';

export interface ListRow {
	id: string;
	title: string;
	sub: string;
	tone: Tone;
	state: string;
	action: 'open' | 'start' | 'activate';
	screen: SessionScreen;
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

// Every workstream's open tasks, as the Tasks card lists them (a closed one is crew's history): what
// needs you, then what is at work or done, then what waits to start.
export const groupTasks = (tasks: ApiTask[], machines: ApiMachine[] = []): ListGroup[] => {
	const sorted = tasks.filter((task) => !task.isClosed).sort(newestFirst);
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
						// As the board says it: what it is and its model, or only that it is inactive.
						sub: session.isActive
							? [
									session.kind === 'chat' ? 'plain session' : 'main session',
									session.model ? describeModel(session.model) : '',
								]
									.filter(Boolean)
									.join(' · ')
							: 'inactive',
						tone: look.tone,
						// The row says only that it needs you; its miniature says what for.
						state: look.tone === 'needs' ? 'Needs you' : look.state,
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
