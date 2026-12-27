// Everything waiting on the developer, pure: asks, blocked calls, replies that ended by asking, tasks
// that say they need you, servers that died. Each row opens the session that answers it.
import { isServerFailing } from '../crew/derive.js';
import type {
	ApiAsk,
	ApiDenial,
	ApiMachine,
	ApiSessionSummary,
	ApiTask,
	ApiWorkstream,
} from '../../api/schema.js';
import { baseRef, taskNumberOf } from '../../shared/machine-ref.js';
import { crashOf, isOffline, isTaskNeedingYou, openQuestionOf } from '../../api/needs.js';
import { ASK_KIND_WORDS, askTitle, clip } from './look.js';
import type { SessionScreen } from './nav.js';

export interface NeedRow {
	id: string;
	title: string;
	sub: string;
	at: number;
	screen: SessionScreen;
}

interface NeedsParams {
	asks: ApiAsk[];
	denials: ApiDenial[];
	sessions: ApiSessionSummary[];
	workstreams: ApiWorkstream[];
	tasks: ApiTask[];
	machines: ApiMachine[];
}

// A task by its workstream and number, as crew names it; a session by its label.
const labelOf = (sessions: ApiSessionSummary[], ref: string): string => {
	const n = taskNumberOf(ref);
	const base = baseRef(ref);
	const label = sessions.find((session) => session.ref === base)?.label ?? base;

	return n === null ? label : `${label}#${n}`;
};

// Everything waiting on the developer, oldest first: asks, blocked calls, replies that ended by asking,
// servers that died, tasks that say they need you. A secret is answered where it is held.
export const listNeeds = ({
	asks,
	denials,
	sessions,
	workstreams,
	tasks,
	machines,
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
		workstream.servers.filter(isServerFailing).map(
			(server): NeedRow => ({
				id: `server:${workstream.ref}:${server.name}`,
				title: clip(
					`${server.name} ${server.state}${server.detail ? ` · ${server.detail}` : ''}`,
					80,
				),
				sub: `${workstream.label} · dev server`,
				at: Number.MAX_SAFE_INTEGER,
				screen: { kind: 'session', ref: workstream.ref },
			}),
		),
	);
	const handed = new Set(tasks.filter((task) => task.isHanded).map((task) => task.ref));
	// It stopped by itself and stays so until someone restarts it; a task handed over waits on no one.
	const fromCrashes = sessions.flatMap((session): NeedRow[] => {
		const isQuiet = isOffline(machines, session.machine) || handed.has(session.ref);
		const crash = isQuiet ? null : crashOf(session);

		return crash === null
			? []
			: [
					{
						id: `crash:${session.ref}`,
						title: clip(`Claude stopped: ${crash}`, 80),
						sub: `${labelOf(sessions, session.ref)} · restart it`,
						at: Number.MAX_SAFE_INTEGER,
						screen: { kind: 'session', ref: session.ref },
					},
				];
	});
	const alreadyListed = new Set(
		[...fromAsks, ...fromCrashes].map((row) =>
			row.screen.kind === 'session' ? row.screen.ref : '',
		),
	);
	const fromTasks = tasks
		.filter((task) => isTaskNeedingYou(task) && !alreadyListed.has(task.ref))
		.map(
			(task): NeedRow => ({
				id: `task:${task.ref}`,
				title: task.summary ? clip(task.summary, 80) : task.title,
				sub: `${task.workstream}#${task.n} · task`,
				at: Date.parse(task.updated) || 0,
				screen: { kind: 'session', ref: task.ref },
			}),
		);

	const hasRow = new Set([...fromAsks, ...fromDenials, ...fromTasks].map((row) => row.screen.ref));
	// Its own row only while nothing else already leads to that session.
	const fromReplies = sessions.flatMap((session): NeedRow[] => {
		const question = openQuestionOf(session);

		return question === null || hasRow.has(session.ref) || handed.has(session.ref)
			? []
			: [
					{
						id: `reply:${session.ref}`,
						title: clip(question.text, 80),
						sub: `${labelOf(sessions, session.ref)} · asked you`,
						at: question.at,
						screen: { kind: 'session', ref: session.ref },
					},
				];
	});

	return [
		...fromAsks,
		...fromDenials,
		...fromReplies,
		...fromTasks,
		...fromCrashes,
		...fromServers,
	].sort((a, b) => a.at - b.at);
};
