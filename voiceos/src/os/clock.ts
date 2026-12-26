// Time as the workspace reads it: one seam, so a spec moves it by hand instead of waiting.
export type CancelTimer = () => void;

export interface Clock {
	now: () => number;
	// Runs once after `ms`, unless cancelled.
	after: (ms: number, run: () => void) => CancelTimer;
}

export const SYSTEM_CLOCK: Clock = {
	now: Date.now,
	after: (ms, run) => {
		const timer = setTimeout(run, ms);

		// A pending workspace timer never holds the process open.
		timer.unref();

		return () => clearTimeout(timer);
	},
};
