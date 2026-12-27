// What the Crew session is setting up, pure: the repos and the workstream its latest setup commands
// name. Read from the commands alone, never from what anyone said, and gone once crew was told to remove it.
import type { StreamItem } from '../../shared/protocol.js';
import { isTaskRef } from '../../shared/machine-ref.js';
import { type CrewCall, PREVIEW_FLAGS, readCrewCalls, readOutcome } from './recorded.js';

export interface SetupJob {
	// The line of the stream it began with.
	id: string;
	// null: this Mac.
	machine: string | null;
	repos: string[];
	// Its workstream, as crew names it there; null before Crew made one.
	ref: string | null;
	// Nothing was said to Crew since: what it does now is this.
	isCurrent: boolean;
}

type Step =
	| { kind: 'repo'; name: string }
	| { kind: 'workstream'; ref: string; repos: string[] }
	// The repo itself, or only its place in a workstream.
	| { kind: 'repo_removed'; name: string }
	// A workstream, or a project with all of its own.
	| { kind: 'removed'; name: string }
	| { kind: 'renamed'; from: string; to: string };

const REPO_NOUNS = new Set(['repo', 'project']);
const WORKSTREAM_NOUNS = new Set(['workstream', 'worktree']);
const DEV_VERBS = new Set(['add', 'setup']);
const SETUP_READS = new Set(['status', 'logs']);
const GIT_URL = /^[a-z+]+:\/\/|^[^/\s]+@[^/\s]+:/;

const isRef = (name: string): boolean => name.includes('/') && !isTaskRef(name);

// A repo added by its link alone is named by crew after it.
const repoNameOf = (word: string): string =>
	GIT_URL.test(word)
		? (word
				.replace(/\/+$/, '')
				.split(/[/:]/)
				.at(-1)
				?.replace(/\.git$/, '') ?? word)
		: word;

const readRemoval = (words: string[]): Step | null => {
	const [noun = '', name, repo] = words;

	// Bare crew rm <project> removes a project.
	if (!name) {
		return noun ? { kind: 'removed', name: noun } : null;
	}

	if (WORKSTREAM_NOUNS.has(noun) || noun === 'workspace') {
		return { kind: 'removed', name };
	}

	if (!REPO_NOUNS.has(noun)) {
		return null;
	}

	return { kind: 'repo_removed', name: isRef(name) ? (repo ?? '') : name };
};

const stepOf = ({ args }: CrewCall): Step | null => {
	if (args.some((arg) => PREVIEW_FLAGS.includes(arg) || arg === '--status')) {
		return null;
	}

	const words = args.filter((arg) => !arg.startsWith('-'));
	const [verb = '', noun = '', name = '', ...rest] = words;

	if (verb === 'rm') {
		return readRemoval(words.slice(1));
	}

	// Installed again: crew setup <ref>, or its project alone when that has one workstream.
	if (verb === 'setup' && noun && !SETUP_READS.has(noun)) {
		return { kind: 'workstream', ref: noun, repos: [] };
	}

	if (!name) {
		return null;
	}

	if (verb === 'rename') {
		const [to] = rest;
		const [project = ''] = name.split('/');

		return WORKSTREAM_NOUNS.has(noun) && isRef(name) && to
			? { kind: 'renamed', from: name, to: to.includes('/') ? to : `${project}/${to}` }
			: null;
	}

	const repo = repoNameOf(name);

	if (
		verb === 'add' &&
		(WORKSTREAM_NOUNS.has(noun) || (REPO_NOUNS.has(noun) && isRef(name) && repo === name))
	) {
		return { kind: 'workstream', ref: name, repos: rest };
	}

	const isRepo =
		((verb === 'add' || verb === 'check') && REPO_NOUNS.has(noun)) ||
		(verb === 'dev' && DEV_VERBS.has(noun));

	return isRepo ? { kind: 'repo', name: repo } : null;
};

// What only counts once crew did it: one the developer refused changed nothing. The rest shows from its
// start, and a check or an install that failed is what the checks are there to show.
const needsSuccess = ({ kind }: Step): boolean =>
	kind === 'removed' || kind === 'repo_removed' || kind === 'renamed';

// A row of crew's list for a ref as a command names it: a project alone means its only workstream.
export const isRowOf = (row: { ref: string }, ref: string): boolean =>
	row.ref === ref || (!ref.includes('/') && row.ref.startsWith(`${ref}/`));

const isRemovedBy = (removed: string, ref: string): boolean =>
	ref === removed || ref.startsWith(`${removed}/`);

interface Repo {
	machine: string | null;
	name: string;
}

interface Progress {
	job: SetupJob | null;
	// Every repo set up in this conversation: a workstream made of them a message later is the same job.
	known: Repo[];
}

const foldRepoRemoved = ({ job, known }: Progress, removed: Repo): Progress => {
	const kept = known.filter(
		(repo) => repo.machine !== removed.machine || repo.name !== removed.name,
	);

	if (!job || job.machine !== removed.machine) {
		return { job, known: kept };
	}

	const repos = job.repos.filter((name) => name !== removed.name);

	return { job: job.ref === null && repos.length === 0 ? null : { ...job, repos }, known: kept };
};

interface FoldStepParams {
	progress: Progress;
	id: string;
	machine: string | null;
	step: Step;
}

const foldStep = ({ progress, id, machine, step }: FoldStepParams): Progress => {
	const { job, known } = progress;

	if (step.kind === 'repo_removed') {
		return foldRepoRemoved(progress, { machine, name: step.name });
	}

	if (step.kind === 'removed' || step.kind === 'renamed') {
		const isHere = job !== null && job.machine === machine && job.ref !== null;

		if (step.kind === 'renamed') {
			return isHere && job.ref === step.from ? { job: { ...job, ref: step.to }, known } : progress;
		}

		// Its workstream gone, a repo left on crew's list is no setup.
		return isHere && isRemovedBy(step.name, job.ref ?? '') ? { job: null, known } : progress;
	}

	const base: SetupJob =
		job?.isCurrent && job.machine === machine
			? job
			: { id, machine, repos: [], ref: null, isCurrent: true };
	const withRepos = (names: string[]): string[] => [...new Set([...base.repos, ...names])];

	if (step.kind === 'repo') {
		return {
			job: { ...base, repos: withRepos([step.name]) },
			known: [...known, { machine, name: step.name }],
		};
	}

	const setUpHere = step.repos.filter((name) =>
		known.some((repo) => repo.machine === machine && repo.name === name),
	);

	return { job: { ...base, ref: step.ref, repos: withRepos(setUpHere) }, known };
};

const foldItem = (progress: Progress, item: StreamItem, outcome: boolean | null): Progress => {
	if (item.kind === 'user') {
		// The server's own retry of an allowed call, and another session's question, ask nothing new.
		return item.isApproval || item.from
			? progress
			: { ...progress, job: progress.job && { ...progress.job, isCurrent: false } };
	}

	if (item.kind !== 'tool' || item.name !== 'Bash' || !item.summary.startsWith('run ')) {
		return progress;
	}

	return readCrewCalls(item.summary.slice('run '.length)).reduce((sum, call) => {
		const step = stepOf(call);

		return step && (outcome || !needsSuccess(step))
			? foldStep({ progress: sum, id: item.id, machine: call.machine, step })
			: sum;
	}, progress);
};

export const findSetupJob = (stream: StreamItem[]): SetupJob | null =>
	stream.reduce((progress, item, index) => foldItem(progress, item, readOutcome(stream, index)), {
		job: null,
		known: [],
	} as Progress).job;

// The page holds only the latest lines: a job that began before them goes on as the one it was, with the
// repos named in the lines that left.
export const carryOver = (
	last: SetupJob | null,
	next: SetupJob | null,
	stream: { id: string }[],
): SetupJob | null => {
	const hasLeft = last !== null && !stream.some((item) => item.id === last.id);

	if (!next?.isCurrent || !hasLeft || !last.isCurrent || last.machine !== next.machine) {
		return next;
	}

	return {
		...next,
		id: last.id,
		repos: [...new Set([...last.repos, ...next.repos])],
		ref: next.ref ?? last.ref,
	};
};
