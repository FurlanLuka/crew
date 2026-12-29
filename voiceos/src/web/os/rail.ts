// What Chat's sidebar lists, pure: Setup, then every active session in the order it was activated, each
// with its open tasks by number. Nothing said or done moves a row, so a session is always found in the
// same place.
import type { ApiSessionSummary } from '../../api/schema.js';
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
	type Tone,
} from './look.js';
import type { Overview } from './os-context.js';

export interface RailTask {
	ref: string;
	title: string;
	tone: Tone;
	state: string;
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

// Needs you says it first; then the machine's name says which one is away.
const stateIn = (overview: Overview, session: ApiSessionSummary): SessionLook => {
	const look = lookIn(overview, session);
	const state =
		look.tone !== 'needs' && isOffline(overview.machines, session.machine)
			? `${machineTitle(overview.machines, session.machine)} is offline`
			: look.state;

	return { tone: look.tone, state: [state, skipNote(session)].filter(Boolean).join(' · ') };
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
			tone: toneOfTask(task),
			state: stateOfTask(task),
			isOpen: task.ref === openRef,
			isFolded: task.ref !== openRef && canStartTask(task),
		}));

// openRef: the session or task that is the big card.
export const listRail = (overview: Overview, openRef: string | null): RailSession[] =>
	[
		...overview.sessions.filter((session) => session.kind === 'setup'),
		...inActiveOrder(overview.sessions, overview.active),
	].map((session) => ({
		ref: session.ref,
		title: session.label,
		color: session.color,
		...stateIn(overview, session),
		isOpen: session.ref === openRef,
		tasks: tasksIn(overview, session.ref, openRef),
	}));

// A phone's chip stands for its tasks too: it is lit for an open one, and says when one needs you.
export const toChip = (session: RailSession): RailSession => ({
	...session,
	...(session.tone !== 'needs' && session.tasks.some((task) => task.tone === 'needs')
		? { tone: 'needs' as const, state: 'A task needs you' }
		: {}),
	isOpen: session.isOpen || session.tasks.some((task) => task.isOpen),
	tasks: [],
});
