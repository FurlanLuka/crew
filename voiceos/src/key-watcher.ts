// The keys, read again when one of their files changes (Settings, or `crew server keys set` in a
// terminal): a key added to a running Voice OS is used from the next dictation, with no restart, and
// the page's missing list follows.
import { mkdirSync, watch } from 'node:fs';
import { KEY_FILES, loadKeys, type Keys, type Paths } from './config.js';
import { createLogger } from './log.js';

const log = createLogger('keys');

const WATCHED_FILES = new Set(Object.values(KEY_FILES));
const KEY_NAMES = Object.keys(KEY_FILES) as (keyof Keys)[];

const isSame = (a: Keys, b: Keys): boolean => KEY_NAMES.every((name) => a[name] === b[name]);
const SETTLE_MS = 150;

export interface KeyWatcher {
	readonly current: Keys;
	// Reads the keys again; true when they changed.
	reload: () => boolean;
	stop: () => void;
}

export interface WatchKeysParams {
	paths: Paths;
	env?: Record<string, string | undefined>;
	onChange: (keys: Keys) => void;
	// Tests drive reload themselves.
	isWatched?: boolean;
}

export const watchKeys = ({
	paths,
	env = process.env,
	onChange,
	isWatched = true,
}: WatchKeysParams): KeyWatcher => {
	let current = loadKeys(paths, env);

	const reload = (): boolean => {
		const keys = loadKeys(paths, env);

		if (isSame(keys, current)) {
			return false;
		}

		current = keys;
		// Whether each key is set, never its value.
		log.info(
			'keys reloaded',
			Object.fromEntries(KEY_NAMES.map((name) => [name, Boolean(keys[name])])),
		);
		onChange(current);

		return true;
	};

	let watcher: ReturnType<typeof watch> | null = null;
	let settleTimer: ReturnType<typeof setTimeout> | null = null;

	if (isWatched) {
		try {
			// Made here so a first start with no key yet still sees the first one saved.
			mkdirSync(paths.keysDir, { recursive: true, mode: 0o700 });
			watcher = watch(paths.keysDir, (_event, file) => {
				if (file && !WATCHED_FILES.has(file)) {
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
