import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePaths, type Keys } from './config.js';
import { holdKeyedServices, type KeyedServicesHolder } from './keyed-services.js';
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

const holders: Pick<KeyedServicesHolder<unknown>, 'stop'>[] = [];

afterEach(() => {
	for (const holder of holders.splice(0)) {
		holder.stop();
	}
});

describe('holdKeyedServices', () => {
	it('booted without keys → both saved while running → the holder reads them and says so', async () => {
		const paths = createPaths();
		const changes: Keys[] = [];

		const services = holdKeyedServices({
			paths,
			env: NO_ENV,
			build: (keys) => ({ keys }),
			onChange: (next) => changes.push(next.keys),
		});

		holders.push(services);
		expect(services.current.keys).toEqual({ anthropic: null, soniox: null });

		writeFileSync(join(paths.keysDir, 'anthropic.key'), 'sk-ant-new\n', { mode: 0o600 });
		writeFileSync(join(paths.keysDir, 'soniox.key'), 'sk-son-new\n', { mode: 0o600 });
		await until(() => services.current.keys.soniox === 'sk-son-new', 'both keys read');

		expect(changes.at(-1)).toEqual({ anthropic: 'sk-ant-new', soniox: 'sk-son-new' });
	});

	it('nothing changed → nothing rebuilt; a key replaced → rebuilt with the old let go', () => {
		const paths = createPaths();
		const released: string[] = [];
		let builds = 0;

		mkdirSync(paths.keysDir, { recursive: true });

		const services = holdKeyedServices({
			paths,
			env: NO_ENV,
			isWatched: false,
			build: (keys) => {
				builds++;

				return { keys, id: `build-${builds}` };
			},
			onChange: (_next, previous) => released.push(previous.id),
		});

		expect(services.reload()).toBe(false);
		expect(builds).toBe(1);

		writeFileSync(join(paths.keysDir, 'soniox.key'), 'sk-son\n');
		expect(services.reload()).toBe(true);
		expect(services.current.id).toBe('build-2');
		expect(released).toEqual(['build-1']);
	});
});
