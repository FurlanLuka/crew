// What the page says of a repo's check and of what crew found wrong, pure.
import type { ApiDevServer } from '../../api/schema.js';
import type { CrewCheckStatus, CrewIssue, CrewWorktree } from './types.js';

// crew check project <p> keeps its target as check/<p>: a worktree only crew makes.
const CHECK_PREFIX = 'check/';

export const readCheckFailure = (project: string, worktrees: CrewWorktree[]): CrewIssue | null =>
	worktrees.find((worktree) => worktree.ref === `${CHECK_PREFIX}${project}`)?.issues?.[0] ?? null;

export interface CheckView {
	state: 'passed' | 'running' | 'failed' | 'none';
	// The first thing the check found wrong: from its status, else from the kept check/<p> target.
	failure: CrewIssue | null;
	// When it last decided, for "passed 3 h ago".
	at: string | null;
}

// crew check project <p> --status --json for the repos list and a repo's card. A failure kept as the
// check/<p> worktree counts even before the status says so.
export const readCheck = (
	status: CrewCheckStatus | null,
	project: string,
	worktrees: CrewWorktree[],
): CheckView => {
	const failure = status?.health?.issues[0] ?? readCheckFailure(project, worktrees);
	const state =
		status?.state === 'passed' || status?.state === 'running'
			? status.state
			: status?.state === 'failed' || failure
				? 'failed'
				: 'none';

	return { state, failure, at: status?.at ?? null };
};

// One dev server as a list says it: "web :3000", or just its name when it has no port.
export const describeServer = (server: { name: string; port?: number }): string =>
	server.port ? `${server.name} :${server.port}` : server.name;

// The last line of what crew kept: the error, where the first is often the command that printed it.
const readLastLine = (detail: string): string =>
	detail
		.split('\n')
		.findLast((line) => line.trim())
		?.trim() ?? '';

// One line for an issue crew recorded: "web died · Cannot find module 'next'".
export const describeIssue = (issue: CrewIssue): string => {
	const lastLine = readLastLine(issue.detail);
	const what =
		issue.stage === 'smoke'
			? `${issue.server ?? issue.project} ${issue.reason === 'not listening' ? 'is not listening' : 'died'}`
			: `${issue.project} ${issue.stage} failed`;

	return lastLine ? `${what} · ${lastLine}` : what;
};

// A recorded failure's place in a worktree's making: the stages before it passed, the rest never ran.
const STAGES = ['checkout', 'install', 'smoke'];
const STAGE_LABELS: Record<string, string> = {
	checkout: 'checkout',
	install: 'install',
	smoke: 'servers',
};

export const describeStages = (failedAt: string) => {
	const index = STAGES.indexOf(failedAt);

	return STAGES.map((stage, at) => ({
		name: STAGE_LABELS[stage] ?? stage,
		status: at < index ? ('ok' as const) : at === index ? ('bad' as const) : ('skip' as const),
	}));
};

// Died, or runs without listening where a binding points: every card, Needs you, the first run's row and
// the setup's checks read it the same.
export const isServerFailing = (server: Pick<ApiDevServer, 'state'>): boolean =>
	server.state === 'died' || server.state === 'not listening';
