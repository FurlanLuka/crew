// The hand-overs the server gave each main session, by task ref → the handed time then
// (state.handsDelivered): kept so a restart never delivers one twice.
import { existsSync, readFileSync } from 'node:fs';
import { writeJsonAtomic } from './json-file.js';
import { createLogger } from '../log.js';
import type { Store } from '../state/store.js';

const log = createLogger('tasks');

export const loadHands = (file: string): Record<string, string> => {
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;

		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {};
		}

		return Object.fromEntries(
			Object.entries(parsed).filter(
				(entry): entry is [string, string] => typeof entry[1] === 'string',
			),
		);
	} catch {
		return {};
	}
};

interface PersistHandsParams {
	store: Store;
	file: string;
}

// Call after the first listing: a first start of this version counts what is handed now as given.
export const persistHands = ({ store, file }: PersistHandsParams): void => {
	const isFresh = !existsSync(file);
	let written: Record<string, string> | null = isFresh ? null : loadHands(file);

	store.subscribe((_stamped, state) => {
		const delivered = state.handsDelivered;

		if (delivered === null || JSON.stringify(delivered) === JSON.stringify(written)) {
			return;
		}

		try {
			writeJsonAtomic(file, delivered);
			written = delivered;
		} catch (error) {
			log.warn('hand-overs not saved', { error: String(error) });
		}
	});

	store.dispatch({ type: 'hands_loaded', delivered: written ?? {}, isFresh });
};
