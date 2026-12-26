// crew check repo, started or followed: a clean checkout, the install, then every dev server has to
// answer. One already running (this card opened again) is followed, never started twice.
import { useCallback, useEffect, useState } from 'react';
import { isOk, readCrewLine, runCrew, useCrew } from './api.js';
import { isRunning } from './progress.js';
import type { CrewCheckStatus, CrewSetupStatus } from './types.js';

const POLL_MS = 2_000;
// Crew, a terminal or another tab checks it too.
const VERDICT_POLL_MS = 5_000;

interface RepoCheckState {
	phase: 'idle' | 'starting' | 'following' | 'refused';
	refusal: string;
}

const IDLE: RepoCheckState = { phase: 'idle', refusal: '' };

export interface RepoCheck {
	// Its last verdict, or that it runs.
	last: CrewCheckStatus | null;
	// The run being followed, from its start to its end; null before one was.
	run: CrewSetupStatus | null;
	isBusy: boolean;
	// Why crew did not start it.
	refusal: string;
	start: () => void;
}

export const useRepoCheck = (machine: string, name: string): RepoCheck => {
	const [state, setState] = useState(IDLE);
	const last = useCrew<CrewCheckStatus>(
		machine,
		{ type: 'check_status', project: name },
		{ pollMs: VERDICT_POLL_MS },
	);
	const isAlreadyRunning = last.data?.state === 'running';
	const status = useCrew<CrewSetupStatus>(
		machine,
		state.phase === 'following' ? { type: 'setup_status', ref: `check/${name}` } : null,
		{ pollMs: POLL_MS },
	);
	// A run just started may not be listed yet: no repo in it is still "starting".
	const run = status.data?.projects.length ? status.data : null;
	const isDone = run !== null && !isRunning(run);

	useEffect(() => {
		if (isAlreadyRunning) {
			setState({ phase: 'following', refusal: '' });
		}
	}, [isAlreadyRunning]);

	useEffect(() => {
		if (isDone) {
			last.refresh();
		}
	}, [isDone, last.refresh]);

	const start = useCallback(() => {
		setState({ phase: 'starting', refusal: '' });

		void runCrew(machine, { type: 'check_project', project: name }).then((reply) => {
			setState(
				isOk(reply)
					? { phase: 'following', refusal: '' }
					: { phase: 'refused', refusal: readCrewLine(reply) || 'crew refused.' },
			);
			// It runs now: the verdict before it is not shown again when it ends.
			last.refresh();
		});
	}, [machine, name, last.refresh]);

	return {
		last: last.data,
		run: state.phase === 'following' ? run : null,
		isBusy: state.phase === 'starting' || (state.phase === 'following' && !isDone),
		refusal: state.refusal,
		start,
	};
};
