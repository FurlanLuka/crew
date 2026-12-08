import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePaths, type Keys } from './config.js';
import { type KeyWatcher, watchKeys } from './key-watcher.js';
import { configureLog } from './log.js';

configureLog({ quiet: true });

// No key in the environment: the files are the only source, as on a fresh machine.
const NO_ENV = {};

const createPaths = () => {
	const home = mkdtempSync(join(tmpdir(), 'voiceos-keys-'));

	return resolvePaths({ HOME: home, VOICEOS_KEYS_DIR: join(home, 'keys') });
};

const until = async (isDone: () => boolean, what: string): Promise<void> => {
	for (let attempt = 0; attempt < 200; attempt++) {
		if (isDone()) {
			return;
		}

		await Bun.sleep(10);
	}

	throw new Error(`timed out waiting for ${what}`);
};

const NO_KEYS: Keys = { soniox: null, genui: null, genuiAnnounce: null, anthropic: null };

const watchers: KeyWatcher[] = [];

afterEach(() => {
	for (const watcher of watchers.splice(0)) {
		watcher.stop();
	}
});

describe('watchKeys', () => {
	it('booted without a key → saved while running → read and reported', async () => {
		const paths = createPaths();
		const changes: Keys[] = [];
		const keys = watchKeys({ paths, env: NO_ENV, onChange: (next) => changes.push(next) });

		watchers.push(keys);
		expect(keys.current).toEqual(NO_KEYS);

		writeFileSync(join(paths.keysDir, 'soniox.key'), 'sk-son-new\n', { mode: 0o600 });
		await until(() => keys.current.soniox === 'sk-son-new', 'the key read');

		expect(changes.at(-1)).toEqual({ ...NO_KEYS, soniox: 'sk-son-new' });
	});

	it('nothing changed → nothing reported; the key replaced → reported once', () => {
		const paths = createPaths();
		const changes: Keys[] = [];

		mkdirSync(paths.keysDir, { recursive: true });

		const keys = watchKeys({
			paths,
			env: NO_ENV,
			isWatched: false,
			onChange: (next) => changes.push(next),
		});

		expect(keys.reload()).toBe(false);
		expect(changes).toEqual([]);

		writeFileSync(join(paths.keysDir, 'soniox.key'), 'sk-son\n');
		expect(keys.reload()).toBe(true);
		expect(changes).toEqual([{ ...NO_KEYS, soniox: 'sk-son' }]);
	});

	it('the genui keys saved while running → read and reported, soniox untouched', async () => {
		const paths = createPaths();
		const changes: Keys[] = [];
		const keys = watchKeys({ paths, env: NO_ENV, onChange: (next) => changes.push(next) });

		watchers.push(keys);
		writeFileSync(join(paths.keysDir, 'genui.key'), 'gk-browser\n', { mode: 0o600 });
		await until(() => keys.current.genui === 'gk-browser', 'the browser key read');
		writeFileSync(join(paths.keysDir, 'genui-announce.key'), 'gk-announce\n', { mode: 0o600 });
		await until(() => keys.current.genuiAnnounce === 'gk-announce', 'the announce key read');

		expect(changes.at(-1)).toEqual({
			...NO_KEYS,
			genui: 'gk-browser',
			genuiAnnounce: 'gk-announce',
		});
	});
});
