import { createLogger } from '../log.js';
import type { Store } from '../state/store.js';
import {
	DEFAULT_SAMPLE_RATE_HZ,
	SttSession,
	type SttHandle,
	type SttSessionOptions,
} from './stt.js';
import { buildContextTerms } from './tokens.js';
import { saveDebugWav } from './wav.js';

export interface VoiceInputOptions {
	store: Store;
	// Read at each press: a key saved while Voice OS runs is used from the next one.
	apiKey: string | null;
	// A dictation's words so far, for that tab alone; null when they stop showing.
	onWords: (client: string, text: string | null) => void;
	// A dictation ended: its words, as heard, for that tab's input alone. Never routed anywhere. Empty
	// when nothing was heard: the tab still hears that its Done is answered.
	onKept: (client: string, text: string) => void;
	// A dictation that could not run (no key, Soniox failed), for that tab to show.
	onError: (client: string, message: string) => void;
	now?: () => number;
	// VOICEOS_DEBUG_AUDIO=1: each dictation is saved here as a WAV, to replay a bad transcript.
	debugAudioDir?: string | null;
	// A press whose release never arrives (a key-up lost on blur) is ended after this, its words kept.
	maxPressMs?: number;
	createSession?: (options: SttSessionOptions) => SttHandle;
}

interface Dictation {
	client: string;
	stream: SttHandle;
	sampleRate: number;
	chunks: Uint8Array[] | null;
	pressCap: ReturnType<typeof setTimeout>;
	startedAt: number;
	// undefined while it streams; '' when it heard nothing; null when it was cancelled or failed.
	text: string | null | undefined;
	// Released (or ended for it): its stream is finalizing, and ending it again would do nothing good.
	isReleased: boolean;
}

const log = createLogger('voice-in');

// A brain dump runs long; Soniox takes 300 minutes a stream, so this cap is about a forgotten mic.
export const MAX_PRESS_MS = 30 * 60_000;

export const NO_KEY_MESSAGE = 'Dictation needs a Soniox key';

// Long enough for the heard words to be seen (and captured) before they come back.
const SIMULATED_TALK_MS = 1_200;

/**
 * Dictation: a press opens Soniox speech-to-text for its tab, and its words go back into that tab's
 * input when it ends. Nothing heard is ever sent to a session.
 */
export class VoiceInput {
	private live = new Map<string, Dictation>();
	// Each tab's dictations in press order: one that finalizes early still waits its turn.
	private pendingByClient = new Map<string, Dictation[]>();
	private now: () => number;

	constructor(private options: VoiceInputOptions) {
		this.now = options.now ?? Date.now;
	}

	start(client: string, sampleRate = DEFAULT_SAMPLE_RATE_HZ): void {
		const { apiKey } = this.options;

		if (!apiKey) {
			log.info('dictation refused: no Soniox key', { client });
			this.options.onError(client, NO_KEY_MESSAGE);

			return;
		}

		// A press without a release before it (a lost key-up): that one ends and keeps its words.
		const abandoned = this.live.get(client);

		if (abandoned) {
			log.warn('dictation ended without a release: kept', { client, why: 'a new press began' });
			this.finish(abandoned);
		}

		log.info('dictation start', { client, sampleRate });
		// The callbacks only run after the stream exists, so they can close over it.
		let dictation: Dictation;
		const stream = this.openStream({
			apiKey,
			sampleRate,
			onPartial: (text) => {
				if (this.live.get(client) === dictation) {
					this.options.onWords(client, text);
				}
			},
			onFinal: (text) => {
				this.saveRecording(dictation, text);
				this.settle(dictation, text.trim() ? text : '');
			},
			onError: (message) => {
				log.warn('dictation failed', { client, message });
				this.options.onError(client, `Speech recognition failed: ${message}`);
				this.settle(dictation, null);
			},
		});
		const pressCap = setTimeout(() => {
			if (this.live.get(client) === dictation) {
				log.warn('dictation ended without a release: kept', { client, why: 'its limit' });
				this.finish(dictation);
			}
		}, this.options.maxPressMs ?? MAX_PRESS_MS);

		dictation = {
			client,
			stream,
			sampleRate,
			chunks: this.options.debugAudioDir ? [] : null,
			pressCap,
			startedAt: this.now(),
			text: undefined,
			isReleased: false,
		};
		this.live.set(client, dictation);
		this.pendingByClient.set(client, [...(this.pendingByClient.get(client) ?? []), dictation]);
	}

	pushAudio(client: string, chunk: Uint8Array): void {
		const dictation = this.live.get(client);

		if (!dictation) {
			return;
		}

		dictation.stream.send(chunk);
		dictation.chunks?.push(new Uint8Array(chunk));
	}

	stop(client: string): void {
		const dictation = this.live.get(client);

		if (dictation) {
			this.finish(dictation);
		}
	}

	// Discard: the dictation under way, and one still finalizing after Done, are thrown away; nothing
	// of them comes back.
	cancel(client: string): void {
		const pending = [...(this.pendingByClient.get(client) ?? [])].filter(
			(dictation) => dictation.text === undefined,
		);

		for (const dictation of pending) {
			log.info('dictation discarded', { client, durationMs: this.now() - dictation.startedAt });
			this.drop(dictation);
		}
	}

	// Debug: the words come back as a dictation's would — shown as heard while "said", then kept —
	// without a microphone or Soniox. app.ts only lets this through behind a flag.
	simulate(client: string, text: string, holdMs = SIMULATED_TALK_MS): void {
		log.info('simulated dictation', { client, chars: text.length });
		this.options.onWords(client, text);
		setTimeout(() => {
			this.options.onWords(client, null);
			this.options.onKept(client, text);
		}, holdMs);
	}

	// The tab went away: nobody is left to take its words.
	disconnect(client: string): void {
		for (const dictation of [...(this.pendingByClient.get(client) ?? [])]) {
			this.drop(dictation);
		}
	}

	private openStream(options: Omit<SttSessionOptions, 'terms'>): SttHandle {
		const state = this.options.store.state;
		const terms = buildContextTerms({
			refs: state.order,
			machineNames: Object.values(state.machines).map((machine) => machine.name),
			sessionNames: Object.values(state.names),
		});
		const createSession =
			this.options.createSession ??
			((sessionOptions: SttSessionOptions) => new SttSession(sessionOptions));

		return createSession({ ...options, terms });
	}

	// Ends the press; its words come back once the stream has finalized them.
	private finish(dictation: Dictation): void {
		if (dictation.isReleased) {
			return;
		}

		dictation.isReleased = true;
		log.info('dictation stop', {
			client: dictation.client,
			durationMs: this.now() - dictation.startedAt,
		});
		clearTimeout(dictation.pressCap);
		this.release(dictation);
		void dictation.stream.end();
	}

	private drop(dictation: Dictation): void {
		dictation.stream.cancel();
		this.settle(dictation, null);
	}

	private release(dictation: Dictation): void {
		if (this.live.get(dictation.client) === dictation) {
			this.live.delete(dictation.client);
		}
	}

	private settle(dictation: Dictation, text: string | null): void {
		if (dictation.text !== undefined) {
			return;
		}

		dictation.text = text;
		clearTimeout(dictation.pressCap);
		this.release(dictation);

		// A newer press of the same tab may be showing its own words by now.
		if (!this.live.has(dictation.client)) {
			this.options.onWords(dictation.client, null);
		}

		this.flush(dictation.client);
	}

	private flush(client: string): void {
		const queue = this.pendingByClient.get(client) ?? [];

		// One still streaming holds the rest of the queue.
		for (let head = queue[0]; head && head.text !== undefined; head = queue[0]) {
			queue.shift();

			if (head.text !== null) {
				log.info('dictation kept in the input', { client, chars: head.text.length });
				this.options.onKept(client, head.text);
			}
		}

		if (queue.length === 0) {
			this.pendingByClient.delete(client);
		}
	}

	private saveRecording(dictation: Dictation, text: string): void {
		const directory = this.options.debugAudioDir;

		if (!dictation.chunks || !directory) {
			return;
		}

		try {
			log.info(
				'debug audio saved',
				saveDebugWav({
					dir: directory,
					chunks: dictation.chunks,
					sampleRate: dictation.sampleRate,
					text,
				}),
			);
		} catch (error) {
			log.warn('debug audio not saved', { error: String(error) });
		}
	}
}
