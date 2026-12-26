// Whether the first run is over on this Mac: it was finished, or crew had a workstream before it began.
import type { WorktreeInfo } from '../shared/protocol.js';
import type { Store } from '../state/store.js';

// How long after the server's start the page waits for crew's first list: it loads meanwhile, and a crew
// that fails to answer never holds it back.
const FIRST_LIST_MS = 5_000;

export interface FirstRun {
	// Settles once it is known whether this is a first run: a page opened as crew's server starts would
	// be told it is not, and never show it.
	known: () => Promise<void>;
	isOnboarded: () => boolean;
	// Its first project is being set up on the page: a reload or a restart goes on with it.
	isUnderway: () => boolean;
	begin: () => void;
	finish: () => void;
	// Each list crew gave; one that failed is never reported.
	noteListed: (workstreams: WorktreeInfo[]) => void;
}

export const createFirstRun = (store: Store, waitMs = FIRST_LIST_MS): FirstRun => {
	let hasListed = false;
	const listed = Promise.withResolvers<void>();
	const settled = Promise.race([listed.promise, Bun.sleep(waitMs)]);

	const finish = (): void => {
		store.dispatch({ type: 'set_first_run', firstRun: 'done' });
	};

	return {
		known: async () => {
			if (store.state.firstRun === 'new') {
				await settled;
			}
		},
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

			listed.resolve();
		},
	};
};
