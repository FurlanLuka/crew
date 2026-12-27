// What a phone is told of, read off the state, pure: what needs the developer, by session. The same
// rules as Home's list (api/needs.ts), less what a phone has no use for: a confirmation of the
// developer's own act (command, redirect), a blocked call while its session still works, a failing dev
// server (they come and go while code changes), and anything on a machine out of reach.
import { crashOf, isOffline, isTaskNeedingYou, openQuestionOf } from '../api/needs.js';
import { listAsks, listDenials, listMachines, listSessions, listTasks } from '../api/read.js';
import type { ApiSessionSummary } from '../api/schema.js';
import { isRemoteSetupRef, machineOf } from '../shared/machine-ref.js';
import type { State } from '../shared/protocol.js';

export type NeedKind =
	'permission' | 'question' | 'plan' | 'secret' | 'blocked' | 'reply' | 'stopped' | 'task';

export interface PushNeed {
	// The same need keeps its id for as long as it waits, over a restart too.
	id: string;
	// The session that answers it.
	ref: string;
	kind: NeedKind;
}

const STOPPED = 'stopped:';
const TASK = 'task:';

const isAtRest = (session: ApiSessionSummary | undefined): boolean =>
	!session || session.status === 'idle' || session.status === 'stopped';

// Most pressing first, so the first of a session is the one worth saying. A task is told of once its
// turn is over: until then it may still go on by itself.
export const listPushNeeds = (state: State): PushNeed[] => {
	const machines = listMachines(state);
	const sessions = listSessions(state);
	const sessionOf = new Map(sessions.map((session) => [session.ref, session]));
	const tasks = listTasks(state);
	const handed = new Set(tasks.filter((task) => task.isHanded).map((task) => task.ref));

	const asks = listAsks(state).flatMap((ask): PushNeed[] =>
		ask.kind === 'command' || ask.kind === 'redirect'
			? []
			: [{ id: `ask:${ask.id}`, ref: ask.kind === 'secret' ? ask.to : ask.ref, kind: ask.kind }],
	);
	// By its time: the store numbers a blocked call from the start again after a restart.
	const blocked = listDenials(state)
		.filter((denial) => sessionOf.get(denial.ref)?.status === 'idle')
		.map(({ ref, at }): PushNeed => ({ id: `denial:${ref}:${at}`, ref, kind: 'blocked' }));
	const replies = sessions.flatMap((session): PushNeed[] => {
		const question = handed.has(session.ref) ? null : openQuestionOf(session);

		return question
			? [{ id: `reply:${session.ref}:${question.at}`, ref: session.ref, kind: 'reply' }]
			: [];
	});
	const stopped = sessions
		.filter((session) => !handed.has(session.ref) && crashOf(session) !== null)
		.map(({ ref }): PushNeed => ({ id: `${STOPPED}${ref}`, ref, kind: 'stopped' }));
	const waiting = tasks
		.filter((task) => isTaskNeedingYou(task) && isAtRest(sessionOf.get(task.ref)))
		.map(({ ref }): PushNeed => ({ id: `${TASK}${ref}`, ref, kind: 'task' }));

	return [...asks, ...blocked, ...replies, ...stopped, ...waiting].filter(
		({ ref }) => !isRemoteSetupRef(ref) && !isOffline(machines, machineOf(ref)),
	);
};

// A stopped session and a waiting task carry no time of their own, so theirs is one id for good: it is
// new again only once they were seen at work, or a task in another state. Hidden, out of reach or not
// listed yet is no such sign.
export const canNeedAgain = (state: State, id: string): boolean => {
	if (id.startsWith(STOPPED)) {
		const session = state.sessions[id.slice(STOPPED.length)];

		return session !== undefined && session.status !== 'stopped';
	}

	if (!id.startsWith(TASK)) {
		return false;
	}

	const ref = id.slice(TASK.length);
	const status = state.sessions[ref]?.status;
	const task = listTasks(state).find((each) => each.ref === ref);

	return (
		status === 'running' || status === 'blocked' || (task !== undefined && !isTaskNeedingYou(task))
	);
};
