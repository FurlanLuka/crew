// `bun --hot` runs app.ts again in the same process at every edit, and nothing ends what the run before
// started: its sessions' Claude processes stay, one set an edit, until the machine is out of file
// watchers. So each run ends the one before it. A crew that was not started with --hot runs once.
type End = () => Promise<void>;

// Outlives the reload, which makes every module anew.
interface Kept {
	crewRun?: Promise<End>;
}

// One that failed as it started never says how to end it.
const START_MS = 10_000;

interface TakeOverParams {
	kept?: Kept;
	startMs?: number;
}

/** Ends the run before this one, once it has started: two edits may come closer than that. Answers where this one says how to end it. */
export const takeOver = async ({
	kept = globalThis as Kept,
	startMs = START_MS,
}: TakeOverParams = {}): Promise<(end: End) => void> => {
	const before = kept.crewRun;
	const { promise, resolve } = Promise.withResolvers<End>();

	kept.crewRun = promise;

	if (before) {
		const end = await Promise.race([before, Bun.sleep(startMs)]);

		await end?.();
	}

	return resolve;
};
