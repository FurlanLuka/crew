// What the board, a new workstream and a workstream's page read and run, pure: workstreams grouped
// by project, each one's state in a few tags, the row the servers card and the problems strip take,
// and the crew add workstream a form makes.
import type { SetupCommand } from '../../crew/commands.js';
import { CHAT_WORKSPACE } from '../../shared/machine-ref.js';
import { countOf } from '../count.js';
import { isCheckRef } from './derive.js';
import type { CrewIssue, CrewProject, CrewWorkstream, CrewWorktree } from './types.js';

export type Mode = 'worktree' | 'direct';

// How a repo is held, in the page's words: its own copy (crew's default) or the checkout as it is.
export const MODE_LABELS: Record<Mode, string> = { worktree: 'own copy', direct: 'direct' };

export const readMode = (mode: string): Mode => (mode === 'direct' ? 'direct' : 'worktree');

export interface ProjectGroup {
	project: string;
	rows: CrewWorkstream[];
}

// Projects in the order crew lists their first workstream, each with its workstreams.
export const groupByProject = (rows: CrewWorkstream[]): ProjectGroup[] =>
	rows.reduce<ProjectGroup[]>((groups, row) => {
		const group = groups.find((candidate) => candidate.project === row.project);

		if (group) {
			group.rows.push(row);
		} else {
			groups.push({ project: row.project, rows: [row] });
		}

		return groups;
	}, []);

// crew's chat project holds the plain sessions, which Voice OS lists as sessions: never a project of
// the board, its counts or the new-workstream picker (crew reserves the name).
export const listProjectWorkstreams = (rows: CrewWorkstream[]): CrewWorkstream[] =>
	rows.filter((row) => row.project !== CHAT_WORKSPACE);

export const isFolder = (row: Pick<CrewWorkstream, 'repos'>): boolean => row.repos.length === 0;

// The name a person reads: a folder workstream's title (its ref is an id), else its own name.
export const readWorkstreamName = (row: Pick<CrewWorkstream, 'title' | 'workstream'>): string =>
	row.title || row.workstream;

// The repos cell: "store-front · store-api", a direct one said so, or the folder it runs in.
export const describeRepos = (row: Pick<CrewWorkstream, 'repos' | 'path'>): string =>
	isFolder(row)
		? `folder ${row.path}`
		: row.repos
				.map((repo) => (repo.mode === 'direct' ? `${repo.name} (direct)` : repo.name))
				.join(' · ');

export type Tone = 'good' | 'amber' | 'crit' | '';

// A failure in a tag's few words: "store-api · install failed", "web · not listening". The whole
// line, with crew's last log line, is the problems strip's.
export const describeIssueTag = (issue: CrewIssue): string =>
	issue.stage === 'smoke'
		? `${issue.server ?? issue.project} · ${issue.reason === 'not listening' ? 'not listening' : 'died'}`
		: `${issue.project} · ${issue.stage} failed`;

export interface Tag {
	text: string;
	tone: Tone;
}

// A recorded failure outranks everything; then the runners; then what runs. A folder has nothing to
// install or start, so it is simply ready.
export const describeWorkstreamTags = (
	row: Pick<CrewWorkstream, 'repos' | 'installing' | 'dev_running' | 'health'>,
	projects: CrewProject[],
): Tag[] => {
	const issues = row.health?.issues ?? [];
	const [issue] = issues;

	if (issue) {
		return [
			{
				text: issues.length > 1 ? countOf(issues.length, 'issue') : describeIssueTag(issue),
				tone: 'crit',
			},
		];
	}

	if (row.installing) {
		return [{ text: 'setting up…', tone: 'amber' }];
	}

	const servers = row.repos.reduce(
		(count, repo) =>
			count + (projects.find((project) => project.name === repo.name)?.dev_servers?.length ?? 0),
		0,
	);

	return [
		{ text: 'ready', tone: 'good' },
		...(row.dev_running && servers > 0
			? [{ text: `${countOf(servers, 'server')} running`, tone: '' as const }]
			: []),
	];
};

// The row the servers card and the problems strip were written for: a workstream's health is its
// issues.
export const toWorktreeRow = (row: CrewWorkstream): CrewWorktree => ({
	ref: row.ref,
	path: row.path,
	dev_running: row.dev_running,
	installing: row.installing,
	...(row.health?.issues.length ? { issues: row.health.issues } : {}),
});

// What the problems strip reads: every workstream, and the kept checks only ls worktrees lists.
export const toProblemRows = (
	workstreams: CrewWorkstream[],
	worktrees: CrewWorktree[],
): CrewWorktree[] => [
	...workstreams.map(toWorktreeRow),
	...worktrees.filter((row) => isCheckRef(row.ref)),
];

// The workstreams a repo is in, by ref.
export const listWorkstreamsOf = (rows: CrewWorkstream[], repo: string): string[] =>
	rows.filter((row) => row.repos.some((member) => member.name === repo)).map((row) => row.ref);

// The board's lead: what this machine holds and what needs the developer, counted as Voice OS's Home
// counts it (plain sessions apart; the repos the workstreams use).
export const describeBoardLead = (listed: CrewWorkstream[], needs: number): string => {
	const rows = listProjectWorkstreams(listed);
	const projects = new Set(rows.map((row) => row.project)).size;
	const repos = new Set(rows.flatMap((row) => row.repos.map((repo) => repo.name))).size;
	const holds = `${countOf(rows.length, 'workstream')} in ${countOf(projects, 'project')}${repos ? `, over ${countOf(repos, 'repo')}` : ''}.`;

	return needs === 0
		? `${holds} Nothing needs you.`
		: `${holds} ${needs === 1 ? 'One thing needs' : `${needs} things need`} you.`;
};

// A new workstream starts from the repos ticked, from another workstream (its repos and overrides),
// or from a folder and no repos.
export type StartFrom = { kind: 'repos' } | { kind: 'like'; ref: string } | { kind: 'folder' };

export interface PlanWorkstreamParams {
	project: string;
	name: string;
	picks: Record<string, Mode>;
	from: StartFrom;
	dir: string;
	title: string;
	pull: boolean;
}

// The form's crew add workstream, or null while it is not one yet. Direct and own-copy repos are
// one call each way crew takes them: --direct applies to every repo named, so a mix is refused here
// rather than half made.
export const planWorkstream = ({
	project,
	name,
	picks,
	from,
	dir,
	title,
	pull,
}: PlanWorkstreamParams): SetupCommand | null => {
	const ref = `${project.trim()}/${name.trim()}`;

	if (!project.trim() || !name.trim()) {
		return null;
	}

	if (from.kind === 'folder') {
		return dir.trim()
			? {
					type: 'add_workstream',
					ref,
					dir: dir.trim(),
					...(title.trim() ? { title: title.trim() } : {}),
				}
			: null;
	}

	if (from.kind === 'like') {
		return { type: 'add_workstream', ref, like: from.ref, ...(pull ? { pull: true } : {}) };
	}

	const repos = Object.keys(picks);
	const modes = new Set(Object.values(picks));

	if (repos.length === 0 || modes.size > 1) {
		return null;
	}

	return {
		type: 'add_workstream',
		ref,
		repos,
		...(modes.has('direct') ? { direct: true } : {}),
		...(pull ? { pull: true } : {}),
	};
};

// Why the form cannot run yet, said under its button; null when it can.
export const describeBlocker = (params: PlanWorkstreamParams): string | null => {
	if (!params.project.trim()) {
		return 'Pick a project or name a new one.';
	}

	if (!params.name.trim()) {
		return 'Give it a name.';
	}

	if (params.from.kind === 'folder') {
		return params.dir.trim() ? null : 'Name the folder it runs in.';
	}

	if (params.from.kind === 'like') {
		return null;
	}

	const modes = new Set(Object.values(params.picks));

	if (modes.size === 0) {
		return 'Tick the repos it needs.';
	}

	return modes.size > 1
		? 'Direct and own-copy repos go in one at a time: make it with one kind, then add the other on its page.'
		: null;
};
