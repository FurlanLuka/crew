// Whether the first run is over on this Mac: it was finished, or crew had a workstream before it began.
import type { WorktreeInfo } from '../shared/protocol.js';
import type { Store } from '../state/store.js';

export interface FirstRun {
	isOnboarded: () => boolean;
	// Its first project is being set up on the page: a reload or a restart goes on with it.
	isUnderway: () => boolean;
	begin: () => void;
	finish: () => void;
	// Each list crew gave; one that failed is never reported.
	noteListed: (workstreams: WorktreeInfo[]) => void;
}

export const createFirstRun = (store: Store): FirstRun => {
	let hasListed = false;

	const finish = (): void => {
		store.dispatch({ type: 'set_first_run', firstRun: 'done' });
	};

	return {
		// Before a list came, what crew has is unknown: that is never taken for a first run.
		isOnboarded: () =>
			store.state.firstRun === 'done' || (store.state.firstRun === 'new' && !hasListed),
		isUnderway: () => store.state.firstRun === 'underway',
		begin: () => store.dispatch({ type: 'set_first_run', firstRun: 'underway' }),
		finish,
		// Saved at once, so a Mac emptied later never sees the first run again. Underway, the first
		// workstream is what it is making: only the page ends it then.
		noteListed: (workstreams) => {
			hasListed = true;

			if (workstreams.length > 0 && store.state.firstRun === 'new') {
				finish();
			}
		},
	};
};
