// A session's running sub-agents, as the workstream's rows show them: a count beside the row, and
// the list its badge opens. A sub-agent runs while it is in Session.subagents.
import type { Session } from '../shared/protocol.js';
import { formatAge } from '../state/working.js';
import { countOf } from './count.js';

export interface AgentRow {
	taskId: string;
	type: string;
	description: string;
	// Its latest tool call; null until it makes one.
	step: string | null;
	elapsed: string;
	isBackground: boolean;
}

export const countRunningAgents = (session: Pick<Session, 'subagents'> | undefined): number =>
	session?.subagents.length ?? 0;

export const describeAgentsBadge = (count: number, where: string): string =>
	`${countOf(count, 'agent')} running in ${where}`;

// Oldest first: the order they started in, as the stream shows their Agent lines.
export const listAgentRows = (session: Pick<Session, 'subagents'>, now: number): AgentRow[] =>
	[...session.subagents]
		.sort((first, second) => first.startedAt - second.startedAt)
		.map((subagent) => ({
			taskId: subagent.taskId,
			type: subagent.agentType ?? 'agent',
			description: subagent.description,
			step: subagent.step,
			elapsed: formatAge(now - subagent.startedAt),
			isBackground: subagent.isBackground,
		}));
