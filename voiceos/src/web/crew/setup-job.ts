// What the Crew session is setting up, pure: the repos and the workstream its latest setup commands
// name. Read from the commands alone, never from what anyone said, and gone once crew was told to remove it.
import type { StreamItem } from '../../shared/protocol.js';
import { isTaskRef } from '../../shared/machine-ref.js';
import { type CrewCall, PREVIEW_FLAGS, readCrewCalls } from './recorded.js';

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
	| { kind: 'removed'; name: string };

const REPO_NOUNS = new Set(['repo', 'project']);
const DEV_VERBS = new Set(['add', 'setup']);

const isRef = (name: string): boolean => name.includes('/') && !isTaskRef(name);

const stepOf = ({ args }: CrewCall): Step | null => {
	if (args.some((arg) => PREVIEW_FLAGS.includes(arg) || arg === '--status')) {
		return null;
	}

	const [verb = '', noun = '', name = '', ...rest] = args.filter((arg) => !arg.startsWith('-'));

	if (verb === 'rm') {
		// Bare crew rm <project> removes a project.
		return { kind: 'removed', name: name || noun };
	}

	// Installed again: crew setup <ref>.
	if (verb === 'setup' && isRef(noun)) {
		return { kind: 'workstream', ref: noun, repos: [] };
	}

	if (!name) {
		return null;
	}

	if (verb === 'add' && (noun === 'workstream' || (REPO_NOUNS.has(noun) && isRef(name)))) {
		return { kind: 'workstream', ref: name, repos: rest };
	}

	const isRepo =
		((verb === 'add' || verb === 'check') && REPO_NOUNS.has(noun)) ||
		(verb === 'dev' && DEV_VERBS.has(noun));

	return isRepo ? { kind: 'repo', name } : null;
};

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

const foldRemoved = ({ job, known }: Progress, removed: Repo): Progress => {
	const kept = known.filter(
		(repo) => repo.machine !== removed.machine || repo.name !== removed.name,
	);

	if (!job || job.machine !== removed.machine) {
		return { job, known: kept };
	}

	const isRefGone = job.ref !== null && isRemovedBy(removed.name, job.ref);
	const repos = job.repos.filter((name) => name !== removed.name);

	// Its workstream gone, a repo left on crew's list is no setup.
	return {
		job: isRefGone || (job.ref === null && repos.length === 0) ? null : { ...job, repos },
		known: kept,
	};
};

interface FoldStepParams {
	progress: Progress;
	id: string;
	machine: string | null;
	step: Step;
}

const foldStep = ({ progress, id, machine, step }: FoldStepParams): Progress => {
	if (step.kind === 'removed') {
		return foldRemoved(progress, { machine, name: step.name });
	}

	const { job, known } = progress;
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

const foldItem = (progress: Progress, item: StreamItem): Progress => {
	if (item.kind === 'user') {
		return { ...progress, job: progress.job && { ...progress.job, isCurrent: false } };
	}

	if (item.kind !== 'tool' || item.name !== 'Bash' || !item.summary.startsWith('run ')) {
		return progress;
	}

	return readCrewCalls(item.summary.slice('run '.length)).reduce((sum, call) => {
		const step = stepOf(call);

		return step ? foldStep({ progress: sum, id: item.id, machine: call.machine, step }) : sum;
	}, progress);
};

export const findSetupJob = (stream: StreamItem[]): SetupJob | null =>
	stream.reduce(foldItem, { job: null, known: [] }).job;
