import { describe, expect, it } from 'bun:test';
import { SPEECH_RATE } from './pcm.js';
import { type PlaybackReport, type SpeechContext, SpeechPlayer } from './player.js';

interface FakeSource {
	buffer: { duration: number } | null;
	onended: (() => void) | null;
	startedAt: number | null;
	stopped: boolean;
	connect: () => void;
	start: (at: number) => void;
	stop: () => void;
}

/** Web Audio stand-in: the test owns the clock and fires each chunk's end itself. */
const fakeContext = () => {
	const sources: FakeSource[] = [];
	const context = {
		currentTime: 0,
		destination: {},
		resume: async () => {},
		createBuffer: (_channels: number, length: number, rate: number) => ({
			duration: length / rate,
			copyToChannel: () => {},
		}),
		createBufferSource: () => {
			const source: FakeSource = {
				buffer: null,
				onended: null,
				startedAt: null,
				stopped: false,
				connect: () => {},
				start: (at) => {
					source.startedAt = at;
				},
				stop: () => {
					source.stopped = true;
				},
			};
			sources.push(source);

			return source;
		},
	};

	return { context, sources };
};

/** Base64 PCM16 lasting this many seconds at the speech rate. */
const chunk = (seconds: number): string => {
	const bytes = new Uint8Array(Math.round(seconds * SPEECH_RATE) * 2).fill(1);

	return btoa(String.fromCharCode(...bytes));
};

const setup = () => {
	const { context, sources } = fakeContext();
	const reports: PlaybackReport[] = [];
	const player = new SpeechPlayer({
		report: (r) => reports.push(r),
		createContext: () => context as unknown as SpeechContext,
	});

	/** Moves the clock to where a chunk ends and fires its end, as the browser would. */
	const finish = (source: FakeSource | undefined) => {
		context.currentTime = (source?.startedAt ?? 0) + (source?.buffer?.duration ?? 0);
		source?.onended?.();
	};

	return { context, sources, reports, player, finish };
};

describe('SpeechPlayer', () => {
	it('end after the last chunk played → done reported once, with the full length', () => {
		const { sources, reports, player, finish } = setup();
		player.play(1, chunk(0.5));
		finish(sources[0]);

		player.end(1);
		sources[0]?.onended?.();

		expect(reports).toEqual([{ messageIndex: 1, playedSeconds: 0.5, done: true }]);
	});

	it('end before the last chunk finished → nothing yet; done once it ends', () => {
		const { sources, reports, player, finish } = setup();
		player.play(1, chunk(0.5));
		player.play(1, chunk(0.25));

		player.end(1);
		finish(sources[0]);
		const afterFirst = [...reports];
		finish(sources[1]);
		sources[1]?.onended?.();

		expect(afterFirst).toEqual([]);
		expect(reports).toEqual([{ messageIndex: 1, playedSeconds: 0.75, done: true }]);
	});

	it('end for a message that never played → done at once with nothing heard', () => {
		const { reports, player } = setup();

		player.end(4);

		expect(reports).toEqual([{ messageIndex: 4, playedSeconds: 0, done: true }]);
	});

	it('cancel mid-playback → stops every chunk and reports how far it got', () => {
		const { context, sources, reports, player } = setup();
		player.play(2, chunk(1));
		player.play(2, chunk(1));
		context.currentTime = 0.52;

		player.cancel(2);

		expect(sources.map((s) => s.stopped)).toEqual([true, true]);
		expect(reports).toEqual([{ messageIndex: 2, playedSeconds: 0.5, done: true }]);
	});

	it('chunks of one message → scheduled back to back, without a gap', () => {
		const { sources, player } = setup();

		player.play(1, chunk(0.5));
		player.play(1, chunk(0.5));

		expect(sources.map((s) => s.startedAt)).toEqual([0.02, 0.52]);
	});
});
