// `bun --hot` runs the server again in the same process at every edit, and nothing ends what the run
// before started: its sessions' Claude processes stay, one set an edit, until the machine is out of file
// watchers. So each run ends the one before it. A crew that was not started with --hot runs once.
import { createLogger } from './log.js';

const log = createLogger('main');

type Step = () => unknown;

interface Run {
	// Settles once it is up, or failed: what it had started by then is ended all the same.
	started: Promise<void>;
	steps: Step[];
	port: number;
}

// Outlives the reload, which makes every module anew.
export interface Kept {
	crewRun?: Run;
}

const KEPT = globalThis as Kept;

/** Says how to end something this run started; steps go in the order they were said. */
export const onEnd = (step: Step, kept = KEPT): void => {
	kept.crewRun?.steps.push(step);
};

/** Ends the run: one step that fails keeps none of the others from it. */
export const endRun = async (run = KEPT.crewRun): Promise<void> => {
	for (const step of run?.steps.splice(0) ?? []) {
		try {
			await step();
		} catch (error) {
			log.error('not ended cleanly', { error: String(error) });
		}
	}
};

/** The port of the run before, so a page open on one crew picked stays on it; 0: any. */
export const readPort = (kept = KEPT): number => kept.crewRun?.port ?? 0;

export const keepPort = (port: number, kept = KEPT): void => {
	if (kept.crewRun) {
		kept.crewRun.port = port;
	}
};

/** Ends the run before this one, once it is up (two edits may come closer than that), then starts it. */
export const runAnew = async (start: () => Promise<unknown>, kept = KEPT): Promise<void> => {
	const before = kept.crewRun;
	const { promise, resolve } = Promise.withResolvers<void>();
	const run: Run = { started: promise, steps: [], port: 0 };

	kept.crewRun = run;

	try {
		if (before) {
			await before.started;
			run.port = before.port;
			log.info('edited: the run before this one ends');
			await endRun(before);
		}

		// A newer edit came meanwhile: that one starts instead.
		if (kept.crewRun === run) {
			await start();
		}
	} finally {
		resolve();
	}
};
