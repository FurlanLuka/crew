// What Chat's sidebar lists, pure: Setup, then every active session in the order it was activated, each
// with its open tasks by number. Nothing said or done moves a row, so a session is always found in the
// same place.
import type { ApiSessionSummary, ApiTask } from '../../api/schema.js';
import { isOffline } from '../../api/needs.js';
import { inActiveOrder } from './lists.js';
import {
	canStartTask,
	lookIn,
	machineTitle,
	type SessionLook,
	skipNote,
	stateOfTask,
	toneOfTask,
} from './look.js';
import type { Overview } from './os-context.js';

export interface RailTask extends SessionLook {
	ref: string;
	title: string;
	isOpen: boolean;
	// Waits to be started: counted on its session's row until asked for.
	isFolded: boolean;
}

export interface RailSession extends SessionLook {
	ref: string;
	title: string;
	color: string | null;
	// It is the big card.
	isOpen: boolean;
	tasks: RailTask[];
}

// What it waits on says it first; then which machine is away. Null: neither.
const urgentLookIn = (overview: Overview, session: ApiSessionSummary): SessionLook | null => {
	const look = lookIn(overview, session);

	if (look.tone === 'needs') {
		return look;
	}

	return isOffline(overview.machines, session.machine)
		? {
				tone: look.tone,
				state: `${machineTitle(overview.machines, session.machine)} is offline`,
			}
		: null;
};

const stateIn = (overview: Overview, session: ApiSessionSummary): SessionLook => {
	const look = urgentLookIn(overview, session) ?? lookIn(overview, session);

	return { tone: look.tone, state: [look.state, skipNote(session)].filter(Boolean).join(' · ') };
};

// Its session knows what it waits on before crew's own record of the task does. One handed over or
// closed waits on nobody here.
const taskLookIn = (overview: Overview, task: ApiTask): SessionLook => {
	const session =
		task.isClosed || task.isHanded
			? undefined
			: overview.sessions.find((each) => each.ref === task.ref);

	return (
		(session && urgentLookIn(overview, session)) ?? {
			tone: toneOfTask(task),
			state: stateOfTask(task),
		}
	);
};

// One handed over is its main session's, one closed is history: neither is listed, unless it is open.
const tasksIn = (overview: Overview, workstream: string, openRef: string | null): RailTask[] =>
	overview.tasks
		.filter(
			(task) =>
				task.workstream === workstream &&
				(task.ref === openRef || !(task.isClosed || task.isHanded)),
		)
		.sort((left, right) => left.n - right.n)
		.map((task) => ({
			ref: task.ref,
			title: task.title,
			...taskLookIn(overview, task),
			isOpen: task.ref === openRef,
			isFolded: task.ref !== openRef && canStartTask(task),
		}));

// Two machines can hold a workstream of the same name: the row away from this Mac says where it is.
const titleIn = (overview: Overview, listed: ApiSessionSummary[], session: ApiSessionSummary) =>
	session.machine !== null && listed.filter((each) => each.label === session.label).length > 1
		? `${session.label} · ${machineTitle(overview.machines, session.machine)}`
		: session.label;

// openRef: the session or task that is the big card.
export const listRail = (overview: Overview, openRef: string | null): RailSession[] => {
	const listed = [
		...overview.sessions.filter((session) => session.kind === 'setup'),
		...inActiveOrder(overview.sessions, overview.active),
	];

	return listed.map((session) => ({
		ref: session.ref,
		title: titleIn(overview, listed, session),
		color: session.color,
		...stateIn(overview, session),
		isOpen: session.ref === openRef,
		tasks: tasksIn(overview, session.ref, openRef),
	}));
};

// A phone's chip stands for its tasks too: it is lit for an open one, and says when one needs you.
export const toChip = (session: RailSession): RailSession => ({
	...session,
	...(session.tone !== 'needs' && session.tasks.some((task) => task.tone === 'needs')
		? { tone: 'needs' as const, state: 'A task needs you' }
		: {}),
	isOpen: session.isOpen || session.tasks.some((task) => task.isOpen),
	tasks: [],
});

interface HasSidebarParams {
	isSettingUp: boolean;
	isSmall: boolean;
	isShort: boolean;
	isTight: boolean;
	// The big card; null: none yet.
	main: 'home' | 'other' | null;
	hasSide: boolean;
}

// Always there but while a first project is set up and where there is no room: on a phone's Home, which
// lists what matters itself, on a phone held sideways, and with a side card on a tablet.
export const hasSidebar = ({
	isSettingUp,
	isSmall,
	isShort,
	isTight,
	main,
	hasSide,
}: HasSidebarParams): boolean => {
	if (isSettingUp) {
		return false;
	}

	return isSmall ? !isShort && main === 'other' : !(isTight && hasSide);
};
