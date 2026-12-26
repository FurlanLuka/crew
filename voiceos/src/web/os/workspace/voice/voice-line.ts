import { clientLog } from '../../../client-log.js';
import { type Mic, type MicHandlers, startMic } from './mic.js';
import { type PlaybackReport, type SpeechContext, SpeechPlayer } from './player.js';

export type VoiceStatus = 'off' | 'connecting' | 'on' | 'error';

/** refused: the person, or the browser for them, said no. failed: it did not open, or stopped by itself */
export type MicProblem = 'refused' | 'failed';

/** A microphone just back from another app can fail once and open a moment later */
const RETRY_MS = 500;
/** How long a browser gets to hand the microphone back by itself after the page was away */
const RECOVER_MS = 1000;
/** One that stops again this soon is not worth opening again */
const MIN_LIFE_MS = 2000;

interface VoiceLineOptions {
	/** A mic chunk for the server; dropped by the caller while the socket is down */
	sendAudio: (pcm: ArrayBuffer) => void;
	/** How much of a message was heard, for the voice service to know where a barge-in cut it */
	sendPosition: (report: PlaybackReport) => void;
	/** There is no microphone to be had: voice has to go off on the server too */
	onMicProblem: (problem: MicProblem) => void;
	startMic?: (handlers: MicHandlers) => Promise<Mic>;
	isVisible?: () => boolean;
	wait?: (ms: number) => Promise<void>;
	now?: () => number;
	createContext?: () => SpeechContext;
}

/**
 * The browser's end of a voice call: the microphone going up and the voice service's speech coming down. The server says
 * when voice is on, and nothing is sent before; the mic opens with the click, since Safari can refuse one asked
 * for later. A late permission answer never revives a stopped mic, and one lost while the page was away is opened again.
 */
export class VoiceLine {
	private readonly sendAudio: (pcm: ArrayBuffer) => void;
	private readonly onMicProblem: (problem: MicProblem) => void;
	private readonly openMic: (handlers: MicHandlers) => Promise<Mic>;
	private readonly isVisible: () => boolean;
	private readonly wait: (ms: number) => Promise<void>;
	private readonly now: () => number;
	private readonly player: SpeechPlayer;
	private mic: Mic | null = null;
	private openedAt = 0;
	private status: VoiceStatus = 'off';
	/** From the click, or the server's word, until it all stops */
	private isWanted = false;
	/** Bumped by every mic start and stop: only the latest start may keep its mic */
	private micToken = 0;
	private opening: Promise<void> | null = null;
	/** Muted before the page was left: the person's own doing, never undone here */
	private wasMuted = false;
	private isRecovering = false;

	constructor(options: VoiceLineOptions) {
		this.sendAudio = options.sendAudio;
		this.onMicProblem = options.onMicProblem;
		this.openMic = options.startMic ?? startMic;
		this.isVisible = options.isVisible ?? (() => document.visibilityState === 'visible');
		this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.now = options.now ?? Date.now;
		this.player = new SpeechPlayer({
			report: options.sendPosition,
			...(options.createContext ? { createContext: options.createContext } : {}),
		});
	}

	/** Call from the click that turns voice on: browsers start audio, and give the mic, for a click. */
	start(): void {
		this.isWanted = true;
		this.player.resume();
		void this.ensureMic();
	}

	/** The page is no longer looked at. */
	away(): void {
		this.wasMuted = this.mic?.isMuted() ?? false;
	}

	/** The page is looked at again: browsers put audio to sleep, or take the mic, while it is not. */
	async back(): Promise<void> {
		if (!this.isWanted || this.isRecovering) {
			return;
		}

		this.player.resume();
		const { mic } = this;

		if (!mic) {
			return this.ensureMic();
		}

		mic.resume();

		if (mic.isCapturing() || this.wasMuted) {
			return;
		}

		this.isRecovering = true;
		await this.wait(RECOVER_MS);
		this.isRecovering = false;

		// Stopped, or replaced, meanwhile
		if (this.mic !== mic || mic.isCapturing() || !this.isVisible()) {
			return;
		}

		clientLog('info', 'mic', 'silent after the page was away: opened again');
		this.dropMic();
		await this.ensureMic();
	}

	/** The server's word on voice: on opens the mic, anything but on or connecting stops it all. */
	async onStatus(status: VoiceStatus): Promise<void> {
		if (status !== 'on' && status !== 'connecting') {
			this.stop();
		}

		this.status = status;

		if (status === 'on') {
			this.isWanted = true;
			await this.ensureMic();
		}
	}

	play(messageIndex: number, base64: string): void {
		this.player.play(messageIndex, base64);
	}

	end(messageIndex: number): void {
		this.player.end(messageIndex);
	}

	cancel(messageIndex: number): void {
		this.player.cancel(messageIndex);
	}

	stop(): void {
		this.status = 'off';
		this.isWanted = false;
		this.wasMuted = false;
		this.dropMic();
		this.player.stop();
	}

	private dropMic(): void {
		this.micToken += 1;
		this.opening = null;
		this.mic?.stop();
		this.mic = null;
	}

	/** Open already, or its prompt is up: asked for once. */
	private ensureMic(): Promise<void> {
		if (this.mic) {
			return Promise.resolve();
		}

		this.opening ??= this.startMic(++this.micToken);

		return this.opening;
	}

	private async startMic(token: number, isRetry = false): Promise<void> {
		try {
			const mic = await this.openMic({
				onChunk: (pcm) => {
					if (this.status === 'on') {
						this.sendAudio(pcm.buffer as ArrayBuffer);
					}
				},
				onEnded: () => this.onMicEnded(token),
			});

			// Voice went off, or a newer start took over, while the permission prompt was open
			if (token !== this.micToken) {
				mic.stop();

				return;
			}

			this.mic = mic;
			this.openedAt = this.now();
			this.opening = null;
		} catch (error) {
			// A newer start or a stop took over: this late failure is not the person's answer
			if (token !== this.micToken) {
				return;
			}

			const name = error instanceof Error ? error.name : 'unknown';
			const isVisible = this.isVisible();

			console.warn('[voice-os] microphone did not open', error);
			clientLog('warn', 'mic', 'did not open', { name, isVisible, isRetry });

			// No browser opens one for a page nobody sees: `back` asks again
			if (!isVisible) {
				this.opening = null;

				return;
			}

			// Never after a no: that would ask the person twice
			if (name !== 'NotAllowedError' && !isRetry) {
				await this.wait(RETRY_MS);

				return token === this.micToken ? this.startMic(token, true) : undefined;
			}

			this.opening = null;
			this.onMicProblem(name === 'NotAllowedError' ? 'refused' : 'failed');
		}
	}

	private onMicEnded(token: number): void {
		if (token !== this.micToken) {
			return;
		}

		const lived = this.now() - this.openedAt;

		clientLog('warn', 'mic', 'ended by the browser', { lived, isVisible: this.isVisible() });
		this.dropMic();

		if (!this.isVisible()) {
			return;
		}

		if (lived < MIN_LIFE_MS) {
			this.onMicProblem('failed');

			return;
		}

		void this.ensureMic();
	}
}
