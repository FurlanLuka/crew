// The Anthropic and Soniox keys, read again when a key file changes (Set up's keys sheet, or `crew
// server keys set` in a terminal): a key added to a running Voice OS is used from the next dictation,
// with no restart, and the page's missing list follows.
import { mkdirSync, watch } from 'node:fs';
import { loadKeys, type Keys, type Paths } from './config.js';
import { createLogger } from './log.js';

const log = createLogger('keys');

const KEY_FILES = new Set(['anthropic.key', 'soniox.key']);
const SETTLE_MS = 150;

const isSameKeys = (first: Keys, second: Keys): boolean =>
	first.anthropic === second.anthropic && first.soniox === second.soniox;

export interface KeyedServicesHolder<S> {
	readonly current: S;
	// Reads the keys again; true when they changed and the services were rebuilt.
	reload: () => boolean;
	stop: () => void;
}

export interface HoldKeyedServicesParams<S> {
	paths: Paths;
	env?: Record<string, string | undefined>;
	// previous: what the last keys built, for the parts of it a change leaves alone.
	build: (keys: Keys, previous: S | null) => S;
	// After a rebuild: what was replaced is let go here.
	onChange: (next: S, previous: S) => void;
	// Tests drive reload themselves.
	isWatched?: boolean;
}

export const holdKeyedServices = <S extends { keys: Keys }>({
	paths,
	env = process.env,
	build,
	onChange,
	isWatched = true,
}: HoldKeyedServicesParams<S>): KeyedServicesHolder<S> => {
	let current = build(loadKeys(paths, env), null);

	const reload = (): boolean => {
		const keys = loadKeys(paths, env);

		if (isSameKeys(keys, current.keys)) {
			return false;
		}

		const previous = current;

		current = build(keys, previous);
		// Which keys are set, never their values.
		log.info('keys reloaded', { anthropic: Boolean(keys.anthropic), soniox: Boolean(keys.soniox) });
		onChange(current, previous);

		return true;
	};

	let watcher: ReturnType<typeof watch> | null = null;
	let settleTimer: ReturnType<typeof setTimeout> | null = null;

	if (isWatched) {
		try {
			// Made here so a first start with no keys yet still sees the first one saved.
			mkdirSync(paths.keysDir, { recursive: true, mode: 0o700 });
			watcher = watch(paths.keysDir, (_event, file) => {
				if (file && !KEY_FILES.has(file)) {
					return;
				}

				// A save truncates, then writes: read once it has settled.
				if (settleTimer) {
					clearTimeout(settleTimer);
				}

				settleTimer = setTimeout(reload, SETTLE_MS);
			});
		} catch (error) {
			log.warn('keys not watched; a new key needs a restart', { error: String(error) });
		}
	}

	return {
		get current() {
			return current;
		},
		reload,
		stop: () => {
			if (settleTimer) {
				clearTimeout(settleTimer);
			}

			watcher?.close();
		},
	};
};
