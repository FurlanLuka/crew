// The checks a repo and its workstream go through while Crew sets them up, pure: from crew's own
// records, so each says what happened and never what was planned.
import type { ApiDevServer } from '../../api/schema.js';
import { describeIssue, describeServer, isServerFailing } from './derive.js';
import { listRunnerRows, type RunnerState } from './runner-rows.js';
import { isRowOf } from './setup-job.js';
import type { CrewCheckStatus, CrewProject, CrewSetupStatus, CrewWorkstream } from './types.js';

export interface SetupCheck {
	id: string;
	title: string;
	state: RunnerState;
	// What came of it, or what it waits for.
	says: string;
}

type CheckOutcome = Pick<SetupCheck, 'state' | 'says'>;

interface RepoChecksParams {
	name: string;
	// null: not read yet.
	pool: CrewProject[] | null;
	status: CrewCheckStatus | null;
	isCrewWorking: boolean;
}

const readCheckRow = (status: CrewCheckStatus | null, isCrewWorking: boolean): CheckOutcome => {
	const [issue] = status?.health?.issues ?? [];

	switch (status?.state) {
		case 'running':
			return {
				state: 'running',
				says: listRunnerRows(status)[0]?.side ?? 'starting',
			};
		case 'passed':
			return { state: 'ok', says: 'It installs and runs from a fresh copy' };
		case 'failed':
			return { state: 'failed', says: issue ? describeIssue(issue) : 'It did not finish' };
		default:
			return {
				state: 'waiting',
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
			says: repo ? repo.remote || repo.path || name : 'Setup adds it first',
		},
		{
			id: 'server',
			title: 'Dev server',
			state: hasLooked ? 'ok' : 'waiting',
			says: !hasLooked
				? 'Setup looks for one'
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
	isCrewWorking: boolean;
}

// A dev server that did not come up is no failed install.
const isInstallIssue = ({ stage }: { stage: string }): boolean => stage !== 'smoke';

// A repo of a workstream whose install did not go through; one cut short counts, unless all it still had to
// do was try the dev server.
export const hasInstallFailed = ({
	state,
	issues,
}: Pick<CrewSetupStatus['projects'][number], 'state' | 'issues'>): boolean =>
	issues.length > 0 ? issues.some(isInstallIssue) : state === 'interrupted';

const readInstallRow = ({
	row,
	status,
	isCrewWorking,
}: Pick<WorkstreamChecksParams, 'row' | 'status' | 'isCrewWorking'>): CheckOutcome => {
	if (!row) {
		return { state: 'waiting', says: isCrewWorking ? 'Setup makes it next' : 'Not in crew' };
	}

	const issue = row.health?.issues.find(isInstallIssue);

	if (issue) {
		return { state: 'failed', says: describeIssue(issue) };
	}

	if (row.installing) {
		const working = listRunnerRows(status).find((each) => each.state === 'running');

		return {
			state: 'running',
			says: working ? `${working.project} · ${working.side}` : 'Installing',
		};
	}

	const cut = status?.projects.find(
		(project) => project.state === 'interrupted' && hasInstallFailed(project),
	);

	return cut
		? { state: 'failed', says: `${cut.project} was cut short` }
		: { state: 'ok', says: row.repos.map((repo) => repo.name).join(', ') };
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

const readServerRow = (servers: ApiDevServer[]): CheckOutcome => {
	const failed = servers.find(isServerFailing);

	if (failed) {
		return { state: 'failed', says: describeServerState(failed) };
	}

	if (servers.length === 0) {
		return { state: 'waiting', says: 'Not started' };
	}

	return {
		state: servers.every((server) => server.state === 'running') ? 'ok' : 'running',
		says: servers.map(describeServerState).join(', '),
	};
};

export const listWorkstreamChecks = ({
	row,
	status,
	servers,
	hasServers,
	isCrewWorking,
}: WorkstreamChecksParams): SetupCheck[] => [
	{
		id: 'install',
		title: 'Workstream installed',
		...readInstallRow({ row, status, isCrewWorking }),
	},
	...(hasServers
		? [{ id: 'running', title: 'Dev server running', ...readServerRow(servers) }]
		: []),
];

// Something of the job still runs or went wrong while installing. A server that stops later is its own
// session's to show.
export const isJobUnsettled = (
	rows: { ref: string; installing: boolean; issues?: { stage: string }[] }[],
	{ ref, repos }: { ref: string | null; repos: string[] },
): boolean =>
	rows.some((row) => {
		const isCheck = repos.some((repo) => row.ref === `check/${repo}`);

		return (
			(isCheck || (ref !== null && isRowOf(row, ref))) &&
			(row.installing || (row.issues ?? []).some((issue) => isCheck || isInstallIssue(issue)))
		);
	});
