import { base64ToPcm16, pcm16ToFloat, playedSeconds, SPEECH_RATE } from './pcm.js';

export interface PlaybackReport {
	messageIndex: number;
	playedSeconds: number;
	done: boolean;
}

interface Message {
	sources: AudioBufferSourceNode[];
	startedAt: number | null;
	totalSeconds: number;
	ended: boolean;
}

/** The slice of the Web Audio API the player uses: tests pass a fake with a clock they move. */
export type SpeechContext = Pick<
	AudioContext,
	'currentTime' | 'destination' | 'resume' | 'createBuffer' | 'createBufferSource'
>;

interface SpeechPlayerOptions {
	report: (report: PlaybackReport) => void;
	/** Called on first use, not at construction: browsers only allow audio after the person interacts */
	createContext?: () => SpeechContext;
}

/** Leaves the first chunk a moment to be scheduled, so its start is never already in the past. */
const START_LEAD_S = 0.02;
/** Timer jitter: a chunk's onended can fire a few ms before currentTime reaches its end. */
const END_SLACK_S = 0.01;

const browserContext = (): SpeechContext => new AudioContext({ sampleRate: SPEECH_RATE });

/** Plays the voice service's speech gaplessly and reports how much of each message was actually heard. */
export class SpeechPlayer {
	private context: SpeechContext | null = null;
	private nextAt = 0;
	private readonly messages = new Map<number, Message>();
	private readonly report: (report: PlaybackReport) => void;
	private readonly createContext: () => SpeechContext;

	constructor({ report, createContext = browserContext }: SpeechPlayerOptions) {
		this.report = report;
		this.createContext = createContext;
	}

	private ctx(): SpeechContext {
		this.context ??= this.createContext();

		return this.context;
	}

	/** Call from a click first: browsers start audio only after the person interacts. */
	resume(): void {
		void this.ctx().resume();
	}

	play(messageIndex: number, base64: string): void {
		const ctx = this.ctx();
		const samples = pcm16ToFloat(base64ToPcm16(base64));

		if (!samples.length) {
			return;
		}

		const buffer = ctx.createBuffer(1, samples.length, SPEECH_RATE);
		buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.connect(ctx.destination);
		const at = Math.max(ctx.currentTime + START_LEAD_S, this.nextAt);
		source.start(at);
		this.nextAt = at + buffer.duration;
		const message = this.messages.get(messageIndex) ?? {
			sources: [],
			startedAt: null,
			totalSeconds: 0,
			ended: false,
		};
		message.startedAt ??= at;
		message.totalSeconds += buffer.duration;
		message.sources.push(source);
		this.messages.set(messageIndex, message);
		source.onended = () => this.maybeDone(messageIndex);
	}

	/** The voice service finished sending: report once the last chunk has played. */
	end(messageIndex: number): void {
		const message = this.messages.get(messageIndex);

		if (!message) {
			this.report({ messageIndex, playedSeconds: 0, done: true });

			return;
		}

		message.ended = true;
		this.maybeDone(messageIndex);
	}

	/** Barge-in: stop now and say how far it got. */
	cancel(messageIndex: number): void {
		const message = this.messages.get(messageIndex);

		if (!message) {
			return;
		}

		const played = playedSeconds({
			startedAt: message.startedAt,
			now: this.ctx().currentTime,
			totalSeconds: message.totalSeconds,
		});
		message.sources.forEach((s) => {
			s.onended = null;
			s.stop();
		});
		this.messages.delete(messageIndex);
		this.nextAt = this.ctx().currentTime;
		this.report({ messageIndex, playedSeconds: played, done: true });
	}

	stop(): void {
		for (const index of [...this.messages.keys()]) {
			this.cancel(index);
		}
	}

	private maybeDone(messageIndex: number): void {
		const message = this.messages.get(messageIndex);

		if (
			!message?.ended ||
			(message.startedAt !== null &&
				this.ctx().currentTime < message.startedAt + message.totalSeconds - END_SLACK_S)
		) {
			return;
		}

		this.messages.delete(messageIndex);
		this.report({
			messageIndex,
			playedSeconds: Math.round(message.totalSeconds * 100) / 100,
			done: true,
		});
	}
}
