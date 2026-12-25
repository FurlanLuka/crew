// Every sub-agent running right now, whichever session started it, pure. One on a machine out of
// reach is left out: nothing says it still runs.
import type { ApiMachine, ApiSessionSummary } from '../../api/schema.js';
import { isOffline } from './look.js';

export interface AgentRow {
	// Unique across sessions: a run's own id is only known inside its session.
	id: string;
	ref: string;
	taskId: string;
	title: string;
	session: string;
	type: string;
	// Its latest tool call; null until it makes one.
	step: string | null;
	startedAt: number;
}

interface AgentsParams {
	sessions: ApiSessionSummary[];
	machines: ApiMachine[];
}

// Oldest first, as a session's own agents are listed.
export const listRunningAgents = ({ sessions, machines }: AgentsParams): AgentRow[] =>
	sessions
		.filter((session) => session.kind !== 'setup' && !isOffline(machines, session.machine))
		.flatMap((session) =>
			session.subagents.map(
				(agent): AgentRow => ({
					id: `${session.ref}:${agent.taskId}`,
					ref: session.ref,
					taskId: agent.taskId,
					title: agent.description,
					session: session.label,
					type: agent.agentType ?? 'sub-agent',
					step: agent.step,
					startedAt: agent.startedAt,
				}),
			),
		)
		.sort((a, b) => a.startedAt - b.startedAt);
