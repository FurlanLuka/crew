// Everything waiting on the developer, pure: asks, blocked calls, tasks that say they need you,
// servers that died. Each row opens the session that answers it.
import type {
	ApiAsk,
	ApiDenial,
	ApiSessionSummary,
	ApiTask,
	ApiWorkstream,
} from '../../api/schema.js';
import { baseRef, taskNumberOf } from '../../shared/machine-ref.js';
import { ASK_KIND_WORDS, askTitle, clip, isServerFailing } from './look.js';
import type { SessionScreen } from './nav.js';

export interface NeedRow {
	id: string;
	title: string;
	sub: string;
	at: number;
	screen: SessionScreen;
	// A failing server opens its workstream's servers card, where Fix is.
	side?: 'servers';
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
				side: 'servers',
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
