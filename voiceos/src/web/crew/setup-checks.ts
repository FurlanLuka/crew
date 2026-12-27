// The checks a repo and its workstream go through while Crew sets them up, pure: from crew's own
// records, so each says what happened and never what was planned.
import type { ApiDevServer } from '../../api/schema.js';
import { describeIssue, describeServer } from './derive.js';
import { listRunnerRows, type RunnerState } from './runner-rows.js';
import type { CrewCheckStatus, CrewProject, CrewSetupStatus, CrewWorkstream } from './types.js';

export interface SetupCheck {
	id: string;
	title: string;
	state: RunnerState;
	// What came of it, or what it waits for.
	says: string;
}

interface RepoChecksParams {
	name: string;
	// null: not read yet.
	pool: CrewProject[] | null;
	status: CrewCheckStatus | null;
	isCrewWorking: boolean;
}

const readCheckRow = (status: CrewCheckStatus | null, isCrewWorking: boolean) => {
	const [issue] = status?.health?.issues ?? [];

	switch (status?.state) {
		case 'running':
			return {
				state: 'running' as const,
				says: listRunnerRows(status)[0]?.side ?? 'starting',
			};
		case 'passed':
			return { state: 'ok' as const, says: 'It installs and runs from a fresh copy' };
		case 'failed':
			return { state: 'failed' as const, says: issue ? describeIssue(issue) : 'It did not finish' };
		default:
			return {
				state: 'waiting' as const,
				says: isCrewWorking ? 'In a fresh copy, before anything relies on it' : 'Not checked yet',
			};
	}
};

export const listRepoChecks = ({
	name,
	pool,
	status,
	isCrewWorking,
}: RepoChecksParams): SetupCheck[] => {
	const repo = pool?.find((each) => each.name === name) ?? null;
	const servers = repo?.dev_servers ?? [];
	// Crew says none only once it has looked.
	const hasLooked = repo !== null && (servers.length > 0 || !isCrewWorking);

	return [
		{
			id: 'added',
			title: 'Added to crew',
			state: repo ? 'ok' : isCrewWorking ? 'running' : 'waiting',
			says: repo ? repo.remote || repo.path || name : 'Crew adds it first',
		},
		{
			id: 'server',
			title: 'Dev server',
			state: hasLooked ? 'ok' : 'waiting',
			says: !hasLooked
				? 'Crew looks for one'
				: servers.length > 0
					? servers.map(describeServer).join(', ')
					: 'None, which is fine',
		},
		{ id: 'check', title: 'Installs and runs', ...readCheckRow(status, isCrewWorking) },
	];
};

interface WorkstreamChecksParams {
	// null: not made yet.
	row: CrewWorkstream | null;
	status: CrewSetupStatus | null;
	servers: ApiDevServer[];
	// Its repos have a dev server to start.
	hasServers: boolean;
}

const readInstallRow = (row: CrewWorkstream | null, status: CrewSetupStatus | null) => {
	if (!row) {
		return { state: 'waiting' as const, says: 'Crew makes it next' };
	}

	const issue = row.health?.issues.find((each) => each.stage !== 'smoke');

	if (issue) {
		return { state: 'failed' as const, says: describeIssue(issue) };
	}

	if (row.installing) {
		const working = listRunnerRows(status).find((each) => each.state === 'running');

		return {
			state: 'running' as const,
			says: working ? `${working.project} · ${working.side}` : 'Installing',
		};
	}

	return { state: 'ok' as const, says: row.repos.map((repo) => repo.name).join(', ') };
};

const describeServerState = ({ name, state, url }: ApiDevServer): string => {
	switch (state) {
		case 'running':
			return url ? `${name} · ${url.replace(/^https?:\/\//, '')}` : `${name} is running`;
		case 'starting':
			return `${name} is starting`;
		default:
			return `${name} stopped`;
	}
};

const readServerRow = (servers: ApiDevServer[]) => {
	const failed = servers.find(
		(server) => server.state === 'died' || server.state === 'not listening',
	);

	if (failed) {
		return { state: 'failed' as const, says: describeServerState(failed) };
	}

	if (servers.length === 0) {
		return { state: 'waiting' as const, says: 'Not started' };
	}

	return {
		state: servers.every((server) => server.state === 'running')
			? ('ok' as const)
			: ('running' as const),
		says: servers.map(describeServerState).join(', '),
	};
};

export const listWorkstreamChecks = ({
	row,
	status,
	servers,
	hasServers,
}: WorkstreamChecksParams): SetupCheck[] => [
	{ id: 'install', title: 'Its own copy', ...readInstallRow(row, status) },
	...(hasServers
		? [{ id: 'running', title: 'Dev server running', ...readServerRow(servers) }]
		: []),
];

// Something of the job still runs or went wrong while installing. A server that stops later is its own
// session's to show.
export const isJobOpen = (
	rows: { ref: string; installing: boolean; issues?: { stage: string }[] }[],
	{ ref, repos }: { ref: string | null; repos: string[] },
): boolean =>
	rows.some((row) => {
		const isCheck = repos.some((repo) => row.ref === `check/${repo}`);

		return (
			(isCheck || row.ref === ref) &&
			(row.installing || (row.issues ?? []).some((issue) => isCheck || issue.stage !== 'smoke'))
		);
	});
