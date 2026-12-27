// A setup runner's row as the servers card draws it, pure: one per repo being checked out, with
// crew's own step names.
import { type LineState, readStepState } from './progress.js';
import type { CrewSetupStatus } from './types.js';

export type RunnerState = 'waiting' | 'running' | 'ok' | 'failed';

export interface RunnerStep {
	name: string;
	state: LineState;
}

export interface RunnerRow {
	project: string;
	state: RunnerState;
	steps: RunnerStep[];
	// Right of the row: the step running now, or how it ended.
	side: string;
}

export const DOT_BY_STATE: Record<RunnerState, string> = {
	ok: 'ok',
	failed: 'ask',
	running: 'run',
	waiting: 'ring',
};

const readRunnerState = (projectState: string, steps: RunnerStep[]): RunnerState => {
	switch (projectState) {
		case 'ok':
			return 'ok';
		case 'failed':
		case 'interrupted':
			return 'failed';
		default:
			return steps.length === 0 ? 'waiting' : 'running';
	}
};

const SIDE: Record<RunnerState, string> = {
	waiting: 'waiting',
	running: '',
	ok: 'ready',
	failed: 'failed',
};

export const listRunnerRows = (status: Pick<CrewSetupStatus, 'projects'> | null): RunnerRow[] =>
	(status?.projects ?? []).map((project) => {
		const steps = project.steps.map((step) => ({ name: step.name, state: readStepState(step) }));
		const state = readRunnerState(project.state, steps);

		return {
			project: project.project,
			state,
			steps,
			side: SIDE[state] || (steps.findLast((step) => step.state === 'wait')?.name ?? 'working'),
		};
	});
