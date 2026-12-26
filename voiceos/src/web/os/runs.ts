// What ran beside a session, as one list for its Agents card, pure: its sub-agents' transcripts
// and other sessions' asks of it (a read-only copy's steps), sub-agents first, and what still runs ahead
// of what ended.
import type { ApiSession, ApiSessionRuns } from '../../api/schema.js';
import type { SubagentItem } from '../../shared/protocol.js';

export interface Run {
	kind: 'subagent' | 'peer';
	id: string;
	// A sub-agent's Agent call: its line in the stream opens it by this id.
	toolUseId: string | null;
	title: string;
	sub: string;
	isRunning: boolean;
	items: SubagentItem[];
	// A peer ask's answer as the copy gave it; a sub-agent's report is its last text (splitRunReport).
	answer: string | null;
}

const byRunningFirst = (a: Run, b: Run): number => Number(b.isRunning) - Number(a.isRunning);

// Its machine out of reach, nothing says they still run.
export const countRunningAgents = ({
	session,
	isOffline,
}: {
	session: Pick<ApiSession, 'subagents'>;
	isOffline: boolean;
}): number => (isOffline ? 0 : session.subagents.length);

export const describeRunCount = (runs: Run[]): string => {
	const running = runs.filter((run) => run.isRunning).length;
	const ended = runs.length - running;

	return `${running === 0 ? 'None' : running} running${ended > 0 ? `, ${ended} finished` : ''}.`;
};

export const listRuns = (runs: ApiSessionRuns | null): Run[] =>
	[
		...(runs?.subagents ?? []).map(
			(run): Run => ({
				kind: 'subagent',
				id: run.taskId,
				toolUseId: run.toolUseId,
				title: run.description,
				sub: `${run.agentType ?? 'sub-agent'} · ${run.isRunning ? 'running' : 'done'}`,
				isRunning: run.isRunning,
				items: run.items,
				answer: null,
			}),
		),
		...(runs?.peers ?? []).map(
			(run): Run => ({
				kind: 'peer',
				id: run.requestId,
				toolUseId: null,
				title: run.text,
				sub: `${run.kind === 'secret' ? 'secret for' : 'asked by'} ${run.fromLabel} · ${run.status}`,
				isRunning: run.settledAt === null,
				items: run.items,
				answer: run.answer,
			}),
		),
	].sort(byRunningFirst);

// The run a side card names: by its own id, or by the Agent call that started it.
export const findRun = (runs: Run[], id: string): Run | undefined =>
	runs.find((run) => run.id === id || run.toolUseId === id);
