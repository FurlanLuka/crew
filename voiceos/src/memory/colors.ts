import { readFileSync } from 'node:fs';
import { toSessionColor } from '../shared/colors.js';
import { createLogger } from '../log.js';
import type { Store } from '../state/store.js';
import { writeJsonAtomic } from './json-file.js';

const log = createLogger('colors');

export const loadColors = (file: string): Record<string, string> => {
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;

		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {};
		}

		return Object.fromEntries(
			Object.entries(parsed).flatMap(([ref, raw]) => {
				const color = typeof raw === 'string' ? toSessionColor(raw) : null;

				return color ? [[ref, color]] : [];
			}),
		);
	} catch {
		// A missing or corrupt file starts with no colors.
		return {};
	}
};

interface PersistColorsParams {
	store: Store;
	file: string;
}

// Call after the machines are loaded: colors_loaded drops the colors of machines the state does not know.
export const persistColors = ({ store, file }: PersistColorsParams): void => {
	const loaded = loadColors(file);
	let written = JSON.stringify(loaded);
	// Before the saved colors are merged, state.colors is only what was picked since boot: writing it
	// would lose the rest.
	let isLoaded = false;

	store.subscribe(({ input }, state) => {
		if (input.type === 'colors_loaded') {
			isLoaded = true;
		}

		// The reducer stays pure: a refusal is only visible as a color that did not change.
		if (
			input.type === 'set_color' &&
			input.color !== null &&
			state.colors[input.ref] !== toSessionColor(input.color)
		) {
			log.info('color refused', { ref: input.ref, known: Boolean(state.sessions[input.ref]) });
		}

		const json = JSON.stringify(state.colors);

		if (!isLoaded || json === written) {
			return;
		}

		try {
			writeJsonAtomic(file, state.colors);
			written = json;
			log.info('colors saved', { input: input.type, count: Object.keys(state.colors).length });
		} catch (error) {
			log.warn('colors not saved', { error: String(error) });
		}
	});

	log.info('colors loaded', { count: Object.keys(loaded).length });
	store.dispatch({ type: 'colors_loaded', colors: loaded });
};
