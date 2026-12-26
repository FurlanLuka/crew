import { describe, expect, it } from 'bun:test';
import type { Mic, MicHandlers } from './mic.js';
import type { SpeechContext } from './player.js';
import { type MicProblem, VoiceLine } from './voice-line.js';

/** A permission prompt the test answers: each start waits until it is granted or refused. */
const setup = () => {
	const prompts: { grant: () => void; refuse: (name?: string) => void }[] = [];
	const mics: { stopped: boolean }[] = [];
	// Beside `mics`: what the browser does to each one
	const browser: { handlers: MicHandlers; isMuted: boolean; isAsleep: boolean }[] = [];
	const problems: MicProblem[] = [];
	const sent: ArrayBuffer[] = [];
	const page = { isVisible: true, now: 0 };
	const line = new VoiceLine({
		sendAudio: (pcm) => sent.push(pcm),
		sendPosition: () => {},
		onMicProblem: (problem) => {
			problems.push(problem);
			line.stop();
		},
		createContext: () => ({ resume: async () => {} }) as unknown as SpeechContext,
		isVisible: () => page.isVisible,
		wait: async () => {},
		now: () => page.now,
		startMic: (handlers) =>
			new Promise<Mic>((resolve, reject) => {
				prompts.push({
					grant: () => {
						const mic = { stopped: false };
						const state = { handlers, isMuted: false, isAsleep: false };
						mics.push(mic);
						browser.push(state);
						resolve({
							resume: () => {},
							isMuted: () => state.isMuted,
							isCapturing: () => !state.isMuted && !state.isAsleep,
							stop: () => {
								mic.stopped = true;
							},
						});
					},
					refuse: (name = 'NotAllowedError') => reject(new DOMException('no', name)),
				});
			}),
	});

	return { line, prompts, mics, browser, problems, sent, page };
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
		void line.onStatus('on');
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
		const { line, prompts, problems } = setup();

		const started = line.onStatus('on');
		prompts[0]?.refuse();
		await started;

		expect(problems).toEqual(['refused']);
	});

	it('stopped, then the old prompt is refused → not the person’s answer, nothing reported', async () => {
		const { line, prompts, problems } = setup();

		const started = line.onStatus('on');
		line.stop();
		prompts[0]?.refuse();
		await started;

		expect(problems).toEqual([]);
	});
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const talking = async () => {
	const s = setup();

	s.line.start();
	s.prompts[0]?.grant();
	await s.line.onStatus('on');

	return s;
};

describe('VoiceLine: the mic opens with the click', () => {
	it('asked for before the server answers, once; nothing is sent until voice is on', async () => {
		const { line, prompts, browser, sent } = setup();
		const chunk = new Int16Array([1]);

		line.start();
		expect(prompts).toHaveLength(1);
		prompts[0]?.grant();
		await tick();
		await line.onStatus('connecting');
		browser[0]?.handlers.onChunk(chunk);
		expect(sent).toHaveLength(0);
		await line.onStatus('on');
		browser[0]?.handlers.onChunk(chunk);

		expect(sent).toHaveLength(1);
		expect(prompts).toHaveLength(1);
	});

	it('the server says no → the mic is let go', async () => {
		const { line, prompts, mics } = setup();

		line.start();
		prompts[0]?.grant();
		await tick();
		await line.onStatus('error');

		expect(mics).toEqual([{ stopped: true }]);
	});

	it('it fails, not refused → tried once more, then said as failed', async () => {
		const { line, prompts, problems } = setup();

		line.start();
		prompts[0]?.refuse('NotReadableError');
		await tick();
		expect(prompts).toHaveLength(2);
		expect(problems).toEqual([]);
		prompts[1]?.refuse('AbortError');
		await tick();

		expect(prompts).toHaveLength(2);
		expect(problems).toEqual(['failed']);
	});
});

describe('VoiceLine: the page left and looked at again', () => {
	it('still hearing → left as it is', async () => {
		const { line, prompts } = await talking();

		line.away();
		await line.back();

		expect(prompts).toHaveLength(1);
	});

	it.each(['isMuted', 'isAsleep'] as const)(
		'the browser left it silent (%s) → a new one',
		async (what) => {
			const { line, prompts, mics, browser } = await talking();

			line.away();
			browser[0]![what] = true;
			void line.back();
			void line.back();
			await tick();
			prompts[1]?.grant();
			await tick();

			expect(prompts).toHaveLength(2);
			expect(mics).toEqual([{ stopped: true }, { stopped: false }]);
		},
	);

	it('muted before the page was left → the person’s own doing, left alone', async () => {
		const { line, prompts, browser } = await talking();

		browser[0]!.isMuted = true;
		line.away();
		await line.back();

		expect(prompts).toHaveLength(1);
	});

	it('ended while away → opened when looked at again, not before', async () => {
		const { line, prompts, browser, page, problems } = await talking();

		page.isVisible = false;
		browser[0]?.handlers.onEnded();
		await tick();
		expect(prompts).toHaveLength(1);
		page.isVisible = true;
		void line.back();

		expect(prompts).toHaveLength(2);
		expect(problems).toEqual([]);
	});

	it('asked for while nobody looks, refused → no problem said; asked again on the way back', async () => {
		const { line, prompts, page, problems } = setup();

		page.isVisible = false;
		void line.onStatus('on');
		prompts[0]?.refuse();
		await tick();
		expect(problems).toEqual([]);
		page.isVisible = true;
		void line.back();

		expect(prompts).toHaveLength(2);
	});

	it('voice off → coming back opens nothing', async () => {
		const { line, prompts } = await talking();

		line.stop();
		await line.back();

		expect(prompts).toHaveLength(1);
	});

	it('ended while looked at → opened again; ending again at once → said, not looped', async () => {
		const { prompts, browser, page, problems } = await talking();

		page.now = 60_000;
		browser[0]?.handlers.onEnded();
		prompts[1]?.grant();
		await tick();
		browser[1]?.handlers.onEnded();
		await tick();

		expect(prompts).toHaveLength(2);
		expect(problems).toEqual(['failed']);
	});
});
