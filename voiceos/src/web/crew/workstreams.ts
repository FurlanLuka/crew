// What the Workstreams page, a new workstream and a workstream's card read and run, pure:
// workstreams grouped by project, each one's state, the row the servers card takes, and the crew add
// workstream the form makes.
import type { SetupCommand } from '../../crew/commands.js';
import { CHAT_WORKSPACE } from '../../shared/machine-ref.js';
import { countOf } from '../count.js';
import type { CrewIssue, CrewWorkstream, CrewWorktree } from './types.js';

// crew's chat project holds the plain sessions, which the server lists as sessions: never a project
// of the page or the new-workstream form (crew reserves the name).
export const listProjectWorkstreams = (rows: CrewWorkstream[]): CrewWorkstream[] =>
	rows.filter((row) => row.project !== CHAT_WORKSPACE);

export const isFolder = (row: Pick<CrewWorkstream, 'repos'>): boolean => row.repos.length === 0;

// The name a person reads: a folder workstream's title (its ref is an id), else its ref.
export const readWorkstreamName = (row: Pick<CrewWorkstream, 'title' | 'ref'>): string =>
	row.title || row.ref;

// "store-front, store-api", a direct one said so, or the folder it runs in.
export const describeRepos = (row: Pick<CrewWorkstream, 'repos' | 'path'>): string =>
	isFolder(row)
		? `folder ${row.path}`
		: row.repos
				.map((repo) => (repo.mode === 'direct' ? `${repo.name} (direct)` : repo.name))
				.join(', ');

// A failure in a row's few words: "store-api install failed", "web not listening". The whole line,
// with crew's last log line, is on its card.
export const describeIssueShort = (issue: CrewIssue): string =>
	issue.stage === 'smoke'
		? `${issue.server ?? issue.project} ${issue.reason === 'not listening' ? 'not listening' : 'died'}`
		: `${issue.project} ${issue.stage} failed`;

export interface WorkstreamState {
	kind: 'failed' | 'installing' | 'running' | 'stopped' | 'folder';
	text: string;
}

// A recorded failure outranks everything; then the runners; then what runs. A folder has nothing to
// install or start.
export const readWorkstreamState = (
	row: Pick<CrewWorkstream, 'repos' | 'installing' | 'dev_running' | 'health'>,
): WorkstreamState => {
	const issues = row.health?.issues ?? [];
	const [issue] = issues;

	if (issue) {
		return {
			kind: 'failed',
			text: issues.length > 1 ? countOf(issues.length, 'issue') : describeIssueShort(issue),
		};
	}

	if (row.installing) {
		return { kind: 'installing', text: 'Setting up' };
	}

	if (isFolder(row)) {
		return { kind: 'folder', text: 'Folder' };
	}

	return row.dev_running
		? { kind: 'running', text: 'Running' }
		: { kind: 'stopped', text: 'Stopped' };
};

// The row the servers card was written for: a workstream's health is its issues.
export const toWorktreeRow = (row: CrewWorkstream): CrewWorktree => ({
	ref: row.ref,
	path: row.path,
	dev_running: row.dev_running,
	installing: row.installing,
	...(row.health?.issues.length ? { issues: row.health.issues } : {}),
});

// The workstreams a repo is in, by ref.
export const listWorkstreamsOf = (rows: CrewWorkstream[], repo: string): string[] =>
	rows.filter((row) => row.repos.some((member) => member.name === repo)).map((row) => row.ref);

export interface PlanWorkstreamParams {
	project: string;
	name: string;
	repos: string[];
}

// The projects there are, each once.
export const listProjects = (rows: CrewWorkstream[]): string[] => [
	...new Set(listProjectWorkstreams(rows).map((row) => row.project)),
];

// The project a new workstream most likely joins: one that already holds the picked repos, else the only
// one there is, else one named after the first repo. Nothing while crew has not said what there is: a
// guess then would make a second project.
export const suggestProject = (rows: CrewWorkstream[] | null, picks: string[]): string => {
	if (!rows) {
		return '';
	}

	const [first = ''] = picks;
	const holder = listProjectWorkstreams(rows).find(
		(row) => first && picks.every((pick) => row.repos.some((repo) => repo.name === pick)),
	);
	const known = listProjects(rows);

	return holder?.project ?? (known.length === 1 ? (known[0] ?? '') : first);
};

// The form's crew add workstream, or null while it is not one yet. The bases are pulled first, so it
// starts from what is on origin now.
export const planWorkstream = ({
	project,
	name,
	repos,
}: PlanWorkstreamParams): Extract<SetupCommand, { type: 'add_workstream' }> | null =>
	project.trim() && name.trim() && repos.length > 0
		? { type: 'add_workstream', ref: `${project.trim()}/${name.trim()}`, repos, pull: true }
		: null;

// Under the form: what Create makes, or what is still missing.
export const describeNewWorkstream = (params: PlanWorkstreamParams): string => {
	const command = planWorkstream(params);

	if (command) {
		return `Makes ${command.ref} and installs it.`;
	}

	if (params.repos.length === 0) {
		return 'Pick the repos to work in.';
	}

	return params.name.trim() ? 'Give it a project to be listed under.' : 'Give it a name.';
};
