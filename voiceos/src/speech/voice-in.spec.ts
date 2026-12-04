import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeWav } from './wav.js';
import { Store } from '../state/store.js';
import type { SttSessionOptions } from './stt.js';
import { NO_KEY_MESSAGE, VoiceInput } from './voice-in.js';
import { configureLog } from '../log.js';

configureLog({ quiet: true });

interface CreateHarnessParams {
	apiKey?: string | null;
	debugAudioDir?: string | null;
	maxPressMs?: number;
}

const createHarness = ({
	apiKey = 'k',
	debugAudioDir = null,
	maxPressMs,
}: CreateHarnessParams = {}) => {
	const store = new Store();

	store.dispatch({
		type: 'worktrees',
		worktrees: [
			{
				ref: 'store-front/main',
				label: 'store-front/main',
				branch: '',
				cwd: '/w',
				dirs: [],
				isPinned: false,
			},
		],
	});
	store.dispatch({ type: 'activate', ref: 'store-front/main' });
	store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });

	const sessions: SttSessionOptions[] = [];
	const kept: { client: string; text: string }[] = [];
	const words: { client: string; text: string | null }[] = [];
	const errors: { client: string; message: string }[] = [];
	const cancelled: number[] = [];
	const inputTypes: string[] = [];
	let ends = 0;

	store.subscribe((stamped) => inputTypes.push(stamped.input.type));

	const input = new VoiceInput({
		store,
		apiKey,
		onWords: (client, text) => words.push({ client, text }),
		onKept: (client, text) => kept.push({ client, text }),
		onError: (client, message) => errors.push({ client, message }),
		debugAudioDir,
		...(maxPressMs === undefined ? {} : { maxPressMs }),
		createSession: (options) => {
			const index = sessions.push(options) - 1;

			return {
				send: () => {},
				end: async () => {
					ends += 1;
				},
				cancel: () => {
					cancelled.push(index);
				},
			};
		},
	});

	return {
		store,
		input,
		sessions,
		kept,
		words,
		errors,
		cancelled,
		inputTypes,
		get ends() {
			return ends;
		},
	};
};

const DUMP =
	'okay so the checkout flow, first the retry, then — and this matters — the idempotency key, period.';

describe('dictation', () => {
	it('press, words, release → the words verbatim to that tab alone; no send is dispatched', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.sessions[0]?.onPartial('okay so the checkout');
		expect(harness.words).toEqual([{ client: 'tab-1', text: 'okay so the checkout' }]);

		harness.input.stop('tab-1');
		expect(harness.ends).toBe(1);
		harness.sessions[0]?.onFinal(DUMP);

		expect(harness.kept).toEqual([{ client: 'tab-1', text: DUMP }]);
		expect(harness.words.at(-1)).toEqual({ client: 'tab-1', text: null });
		expect(harness.inputTypes).toEqual([]);
		expect(harness.store.state.sessions['store-front/main']?.queue).toEqual([]);
	});

	it('nothing heard → Done still answered, with no words: the tab settles at once', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.input.stop('tab-1');
		harness.sessions[0]?.onFinal('   ');

		expect(harness.kept).toEqual([{ client: 'tab-1', text: '' }]);
	});

	it('cancelled → the stream is thrown away and nothing comes back', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.sessions[0]?.onPartial('never mind');
		harness.input.cancel('tab-1');

		expect(harness.cancelled).toEqual([0]);
		expect(harness.kept).toEqual([]);
		expect(harness.words).toEqual([
			{ client: 'tab-1', text: 'never mind' },
			{ client: 'tab-1', text: null },
		]);
	});

	it('cancelled after Done, while it finalizes → nothing comes back later', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.sessions[0]?.onPartial('half a thought');
		harness.input.stop('tab-1');
		harness.input.cancel('tab-1');
		harness.sessions[0]?.onFinal('half a thought, finished');

		expect(harness.cancelled).toEqual([0]);
		expect(harness.kept).toEqual([]);
	});

	it("two tabs dictating → each tab's live words go to that tab alone, never into the state", () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.input.start('tab-2');
		harness.sessions[0]?.onPartial('the retries');
		harness.sessions[1]?.onPartial('the search');
		harness.input.stop('tab-1');
		harness.sessions[0]?.onFinal('the retries');

		expect(harness.words).toEqual([
			{ client: 'tab-1', text: 'the retries' },
			{ client: 'tab-2', text: 'the search' },
			{ client: 'tab-1', text: null },
		]);
		expect(harness.kept).toEqual([{ client: 'tab-1', text: 'the retries' }]);
		expect(harness.inputTypes).toEqual([]);
	});

	it('no Soniox key → the tab is told, and no stream opens', () => {
		const harness = createHarness({ apiKey: null });

		harness.input.start('tab-1');

		expect(harness.sessions).toEqual([]);
		expect(harness.errors).toEqual([{ client: 'tab-1', message: NO_KEY_MESSAGE }]);
	});

	it('Soniox fails → the tab hears why, and nothing comes back', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.sessions[0]?.onError('bad key', 'soniox');

		expect(harness.errors).toEqual([
			{ client: 'tab-1', message: 'Speech recognition failed: bad key' },
		]);
		expect(harness.kept).toEqual([]);
	});

	it('a press whose release never comes → ended at its cap, its words still kept', async () => {
		const harness = createHarness({ maxPressMs: 5 });

		harness.input.start('tab-1');
		await Bun.sleep(20);
		expect(harness.ends).toBe(1);

		harness.sessions[0]?.onFinal('the release was lost');
		expect(harness.kept).toEqual([{ client: 'tab-1', text: 'the release was lost' }]);
	});

	it('a new press before a release → the first ends and both come back in press order', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.input.start('tab-1');
		harness.input.stop('tab-1');
		harness.sessions[1]?.onFinal('second');
		expect(harness.kept).toEqual([]);

		harness.sessions[0]?.onFinal('first');
		expect(harness.kept.map((entry) => entry.text)).toEqual(['first', 'second']);
	});

	it('the tab goes away → its dictation is dropped', () => {
		const harness = createHarness();

		harness.input.start('tab-1');
		harness.input.disconnect('tab-1');
		harness.sessions[0]?.onFinal('nobody to take this');

		expect(harness.cancelled).toEqual([0]);
		expect(harness.kept).toEqual([]);
	});

	it('simulated speech → shown while said, then back to the tab as a dictation', async () => {
		const harness = createHarness();

		harness.input.simulate('tab-1', DUMP, 5);
		expect(harness.words).toEqual([{ client: 'tab-1', text: DUMP }]);

		await Bun.sleep(20);
		expect(harness.kept).toEqual([{ client: 'tab-1', text: DUMP }]);
		expect(harness.inputTypes).not.toContain('send');
	});

	it('VOICEOS_DEBUG_AUDIO → the press saved as a WAV at its own rate, with what was heard', () => {
		const directory = mkdtempSync(join(tmpdir(), 'voiceos-audio-'));
		const harness = createHarness({ debugAudioDir: directory });

		harness.input.start('tab-1', 48000);
		harness.input.pushAudio('tab-1', new Uint8Array(9600));
		harness.input.stop('tab-1');
		harness.sessions[0]?.onFinal('hello there');

		const wav = readdirSync(directory).find((file) => file.endsWith('.wav')) ?? '';
		const bytes = readFileSync(join(directory, wav));

		expect(decodeWav(new Uint8Array(bytes)).length).toBe(4800);
		expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(48000);
		expect(readFileSync(join(directory, wav.replace('.wav', '.txt')), 'utf8')).toBe(
			'hello there\n',
		);
	});
});
