import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from './json-file.js';
import { createLogger } from '../log.js';
import type { FirstRunState } from '../shared/protocol.js';
import type { Store } from '../state/store.js';

const log = createLogger('setup');

// `onboarded` alone is what earlier releases saved, and what it reads if this Mac goes back to one.
export const loadFirstRun = (file: string): FirstRunState => {
	try {
		const saved = JSON.parse(readFileSync(file, 'utf8')) as {
			onboarded?: unknown;
			isUnderway?: unknown;
		};

		if (saved.onboarded === true) {
			return 'done';
		}

		return saved.isUnderway === true ? 'underway' : 'new';
	} catch {
		// A missing or corrupt file is a first run: first-run.ts ends it on a Mac that has workstreams.
		return 'new';
	}
};

interface PersistFirstRunParams {
	store: Store;
	file: string;
}

// How far the first run is, kept per Mac: loaded at boot, written on every change after.
export const persistFirstRun = ({ store, file }: PersistFirstRunParams): void => {
	let written = loadFirstRun(file);

	store.dispatch({ type: 'set_first_run', firstRun: written });
	store.subscribe((_stamped, state) => {
		const { firstRun } = state;

		if (firstRun === written) {
			return;
		}

		try {
			writeJsonAtomic(file, {
				onboarded: firstRun === 'done',
				...(firstRun === 'underway' ? { isUnderway: true } : {}),
			});
			written = firstRun;
			log.info('first run saved', { firstRun });
		} catch (error) {
			log.warn('first run not saved', { error: String(error) });
		}
	});
};
