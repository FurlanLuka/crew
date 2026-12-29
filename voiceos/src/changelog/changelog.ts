import { join } from 'node:path';
import { type CrewRunner, spawnRunner } from '../crew/adapter.js';
import { createLogger } from '../log.js';
import { SETUP_REF } from '../shared/machine-ref.js';
import { buildWorkerEnv } from '../sessions/worker.js';
import { ChangelogRecorder } from './recorder.js';
import { ChangelogWriter } from './writer.js';

const log = createLogger('changelog');

const CHANGES = new Set([
	'add',
	'rename',
	'join',
	'split',
	'unlink',
	'done',
	'continue',
	'undo',
	'rm',
]);
// crew server stop waits for no one: what is not handed over by then is lost
const STOP_WAIT_MS = 3_000;

interface CreateChangelogParams {
	voiceDir: string;
	home: string;
	findClaude: () => string | null | undefined;
	run?: CrewRunner;
}

/** The changelog of this machine's sessions, on the main and on a remote alike. */
export const createChangelog = ({
	voiceDir,
	home,
	findClaude,
	run = spawnRunner,
}: CreateChangelogParams) => {
	const recorder = new ChangelogRecorder({ run });
	const writer = new ChangelogWriter({
		run,
		env: buildWorkerEnv({ base: process.env, ref: SETUP_REF, home, shouldKeepApiKey: false }),
		findClaude,
		dir: join(voiceDir, 'changelog-writer'),
		onWritten: (ref) => recorder.refreshWorkstream(ref),
	});

	writer.start();

	return {
		recorder,
		/** The page had crew run this: a correction is news to the workstream's sessions. */
		noteRan: ([noun, verb = '', ref]: string[]): void => {
			if (noun === 'changelog' && CHANGES.has(verb) && ref) {
				recorder.refreshWorkstream(ref);
			}
		},
		stop: async (): Promise<void> => {
			writer.stop();

			const isHandedOver = await Promise.race([
				recorder.flush().then(() => true),
				Bun.sleep(STOP_WAIT_MS).then(() => false),
			]);

			if (!isHandedOver) {
				log.warn('stopped before everything was recorded');
			}
		},
	};
};
