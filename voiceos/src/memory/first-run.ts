// Whether the first run is over on this Mac: it was finished, or crew has (or ever had) a workstream.
import type { WorktreeInfo } from '../shared/protocol.js';
import type { Store } from '../state/store.js';

export interface FirstRun {
	isOnboarded: () => boolean;
	finish: () => void;
	// Each list crew gave; one that failed is never reported.
	noteListed: (workstreams: WorktreeInfo[]) => void;
}

export const createFirstRun = (store: Store): FirstRun => {
	let hasListed = false;

	const finish = (): void => {
		if (!store.state.onboarded) {
			store.dispatch({ type: 'set_onboarded', onboarded: true });
		}
	};

	return {
		// Before a list came, what crew has is unknown: that is never taken for a first run.
		isOnboarded: () => store.state.onboarded || !hasListed,
		finish,
		// Saved at once, so a Mac emptied later never sees the first run again.
		noteListed: (workstreams) => {
			hasListed = true;

			if (workstreams.length > 0) {
				finish();
			}
		},
	};
};
