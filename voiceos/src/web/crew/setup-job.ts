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
	// A line that does not prove its commands ("crew rm … | tail") removed or renamed its workstream:
	// where it would be now, null for removed. crew's own list settles it.
	unproven?: { ref: string | null };
}

type Step =
	| { kind: 'repo'; name: string }
	| { kind: 'workstream'; ref: string; repos: string[] }
	// ref null: the repo itself, else only its place in that workstream.
	| { kind: 'repo_removed'; name: string; ref: string | null }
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

	if (WORKSTREAM_NOUNS.has(noun)) {
		return { kind: 'removed', name };
	}

	// The pre-8.0 spelling takes a repo out of a project.
	if (noun === 'workspace' || (REPO_NOUNS.has(noun) && isRef(name))) {
		return repo ? { kind: 'repo_removed', name: repo, ref: name } : null;
	}

	return REPO_NOUNS.has(noun) ? { kind: 'repo_removed', name, ref: null } : null;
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

// One names the other, whichever of the two is the project alone.
const isSameWorkstream = (one: string, other: string): boolean =>
	isRowOf({ ref: one }, other) || isRowOf({ ref: other }, one);

interface Repo {
	machine: string | null;
	name: string;
}

interface Progress {
	job: SetupJob | null;
	// Every repo set up in this conversation: a workstream made of them a message later is the same job.
	known: Repo[];
}

const foldRepoRemoved = (
	{ job, known }: Progress,
	{ machine, name, ref }: Repo & { ref: string | null },
): Progress => {
	// Out of one workstream, it is still crew's.
	const kept =
		ref === null ? known.filter((repo) => repo.machine !== machine || repo.name !== name) : known;
	const isOfJob =
		job?.machine === machine &&
		(ref === null || (job.ref !== null && isSameWorkstream(ref, job.ref)));

	if (!job || !isOfJob) {
		return { job, known: kept };
	}

	const repos = job.repos.filter((each) => each !== name);

	return { job: job.ref === null && repos.length === 0 ? null : { ...job, repos }, known: kept };
};

interface FoldStepParams {
	progress: Progress;
	id: string;
	machine: string | null;
	step: Step;
}

type Move = Extract<Step, { kind: 'removed' | 'renamed' }>;

const isMove = (step: Step): step is Move => step.kind === 'removed' || step.kind === 'renamed';

const isMoveOf = (job: SetupJob, machine: string | null, step: Move): boolean =>
	job.machine === machine &&
	job.ref !== null &&
	isSameWorkstream(step.kind === 'renamed' ? step.from : step.name, job.ref);

const foldUnproven = ({ progress, machine, step }: FoldStepParams): Progress => {
	const { job, known } = progress;

	return job && isMove(step) && isMoveOf(job, machine, step)
		? { job: { ...job, unproven: { ref: step.kind === 'renamed' ? step.to : null } }, known }
		: progress;
};

const foldStep = ({ progress, id, machine, step }: FoldStepParams): Progress => {
	const { job, known } = progress;

	if (step.kind === 'repo_removed') {
		return foldRepoRemoved(progress, { machine, name: step.name, ref: step.ref });
	}

	if (isMove(step)) {
		if (!job || !isMoveOf(job, machine, step)) {
			return progress;
		}

		// Its workstream gone, a repo left on crew's list is no setup.
		return { job: step.kind === 'renamed' ? { ...job, ref: step.to } : null, known };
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

	// Its project alone names the one already known.
	const ref = base.ref !== null && isRowOf({ ref: base.ref }, step.ref) ? base.ref : step.ref;

	return {
		job: { ...base, ref, repos: withRepos(setUpHere), unproven: undefined },
		known,
	};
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

		if (!step || (needsSuccess(step) && !outcome)) {
			return sum;
		}

		const fold = needsSuccess(step) && !call.isProven ? foldUnproven : foldStep;

		return fold({ progress: sum, id: item.id, machine: call.machine, step });
	}, progress);
};

export const findSetupJob = (stream: StreamItem[]): SetupJob | null =>
	stream.reduce((progress, item, index) => foldItem(progress, item, readOutcome(stream, index)), {
		job: null,
		known: [],
	} as Progress).job;

// An unproven removal or rename, by crew's list; null rows: not read yet.
export const settleJob = (job: SetupJob, rows: { ref: string }[] | null): SetupJob | null => {
	const { unproven, ref, ...rest } = job;

	if (!unproven || !rows || (ref !== null && rows.some((row) => isRowOf(row, ref)))) {
		return job;
	}

	return unproven.ref === null ? null : { ...rest, ref: unproven.ref };
};

const MAX_KEPT = 1_000;

// The page holds only the latest lines, and a long setup outlives its first ones: they are kept here, also
// across lines that went by while Crew's card was closed. None at all is a new conversation.
export const joinStream = (kept: StreamItem[], latest: StreamItem[]): StreamItem[] => {
	const [first] = latest;

	if (!first) {
		return [];
	}

	const at = kept.findIndex((item) => item.id === first.id);

	return [...(at < 0 ? kept : kept.slice(0, at)), ...latest].slice(-MAX_KEPT);
};
