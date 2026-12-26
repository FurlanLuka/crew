import { type Mic, startMic } from './mic.js';
import { type PlaybackReport, type SpeechContext, SpeechPlayer } from './player.js';

export type VoiceStatus = 'off' | 'connecting' | 'on' | 'error';

interface VoiceLineOptions {
	/** A mic chunk for the server; dropped by the caller while the socket is down */
	sendAudio: (pcm: ArrayBuffer) => void;
	/** How much of a message was heard, for the voice service to know where a barge-in cut it */
	sendPosition: (report: PlaybackReport) => void;
	/** The person said no to the microphone: voice has to go off on the server too */
	onMicRefused: () => void;
	startMic?: (onChunk: (pcm: Int16Array) => void) => Promise<Mic>;
	createContext?: () => SpeechContext;
}

/**
 * The browser's end of a voice call: the microphone going up and the voice service's speech coming down. The server says
 * when voice is on; this only follows, and makes sure a late permission answer never revives a stopped mic.
 */
export class VoiceLine {
	private readonly sendAudio: (pcm: ArrayBuffer) => void;
	private readonly onMicRefused: () => void;
	private readonly openMic: (onChunk: (pcm: Int16Array) => void) => Promise<Mic>;
	private readonly player: SpeechPlayer;
	private mic: Mic | null = null;
	private status: VoiceStatus = 'off';
	/** Bumped by every mic start and stop: only the latest start may keep its mic */
	private micToken = 0;

	constructor(options: VoiceLineOptions) {
		this.sendAudio = options.sendAudio;
		this.onMicRefused = options.onMicRefused;
		this.openMic = options.startMic ?? startMic;
		this.player = new SpeechPlayer({
			report: options.sendPosition,
			...(options.createContext ? { createContext: options.createContext } : {}),
		});
	}

	/** Call from the click that turns voice on: browsers start audio only after the person interacts. */
	start(): void {
		this.player.resume();
	}

	/** The server's word on voice: on opens the mic, anything but on or connecting stops it all. */
	async onStatus(status: VoiceStatus): Promise<void> {
		// Said again (a reconnect asks twice), its mic is open or its prompt is up already
		const isNew = status !== this.status;

		if (status !== 'on' && status !== 'connecting') {
			this.stop();
		}

		this.status = status;

		if (status === 'on' && isNew) {
			await this.startMic();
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
		this.micToken += 1;
		this.mic?.stop();
		this.mic = null;
		this.player.stop();
	}

	private async startMic(): Promise<void> {
		const token = ++this.micToken;

		try {
			const mic = await this.openMic((pcm) => this.sendAudio(pcm.buffer as ArrayBuffer));

			// Voice went off, or a newer start took over, while the permission prompt was open
			if (token !== this.micToken || this.mic || this.status !== 'on') {
				mic.stop();

				return;
			}

			this.mic = mic;
		} catch (error) {
			// A newer start or a stop took over: this late failure is not the person's answer
			if (token !== this.micToken) {
				return;
			}

			console.warn('[voice-os] microphone refused', error);
			this.onMicRefused();
		}
	}
}
