import { describe, expect, it } from 'bun:test';
import type { Mic } from './mic.js';
import type { SpeechContext } from './player.js';
import { VoiceLine } from './voice-line.js';

/** A permission prompt the test answers: each start waits until it is granted or refused. */
const setup = () => {
	const prompts: { grant: () => void; refuse: () => void }[] = [];
	const mics: { stopped: boolean }[] = [];
	let refused = 0;
	const line = new VoiceLine({
		sendAudio: () => {},
		sendPosition: () => {},
		onMicRefused: () => {
			refused += 1;
		},
		createContext: () => ({}) as SpeechContext,
		startMic: () =>
			new Promise<Mic>((resolve, reject) => {
				prompts.push({
					grant: () => {
						const mic = { stopped: false };
						mics.push(mic);
						resolve({
							stop: () => {
								mic.stopped = true;
							},
						});
					},
					refuse: () => reject(new Error('NotAllowedError')),
				});
			}),
	});

	return { line, prompts, mics, refused: () => refused };
};

describe('VoiceLine', () => {
	it('on, then granted → keeps the mic', async () => {
		const { line, prompts, mics } = setup();

		const started = line.onStatus('on');
		prompts[0]?.grant();
		await started;

		expect(mics).toEqual([{ stopped: false }]);
	});

	it('voice goes off while the prompt is open, then granted → the late mic is stopped', async () => {
		const { line, prompts, mics } = setup();

		const started = line.onStatus('on');
		await line.onStatus('off');
		prompts[0]?.grant();
		await started;

		expect(mics).toEqual([{ stopped: true }]);
	});

	it('"on" said again while the prompt is up → asked once', async () => {
		const { line, prompts, mics } = setup();

		const started = line.onStatus('on');
		await line.onStatus('on');
		prompts[0]?.grant();
		await started;

		expect(prompts).toHaveLength(1);
		expect(mics).toEqual([{ stopped: false }]);
	});

	it('stopped, then on → the mic opens again', async () => {
		const { line, prompts } = setup();

		void line.onStatus('on');
		line.stop();
		void line.onStatus('on');

		expect(prompts).toHaveLength(2);
	});

	it('refused → reported once', async () => {
		const { line, prompts, refused } = setup();

		const started = line.onStatus('on');
		prompts[0]?.refuse();
		await started;

		expect(refused()).toBe(1);
	});

	it('stopped, then the old prompt is refused → not the person’s answer, nothing reported', async () => {
		const { line, prompts, refused } = setup();

		const started = line.onStatus('on');
		line.stop();
		prompts[0]?.refuse();
		await started;

		expect(refused()).toBe(0);
	});
});
