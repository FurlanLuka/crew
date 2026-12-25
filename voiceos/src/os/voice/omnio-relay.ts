import { createLogger } from '../../log.js';
import type { ServerMessage } from '../../shared/os-protocol.js';
import { type Clock, SYSTEM_CLOCK } from '../clock.js';
import type { Observer, TurnOutcome } from '../observer.js';
import { isUnspoken, type Outcome, refused, SPOKEN } from '../session/outcome.js';
import type { WorkspaceSession } from '../session/session.js';
import { isSameRequest } from './early-turn.js';
import { EarlyTurns } from './early-turns.js';
import { EMPTY_HEARING, finishHearing, foldHearing, type Hearing } from './hearing.js';
import { omnioCreateBodyOf } from './omnio-prompt.js';
import { OMNIO, type OmnioTransport } from './omnio-socket.js';
import {
	compactScreen,
	omnioFrameOf,
	type OmnioMessage,
	requestOf,
	toToolResult,
	workspaceDoneEvent,
} from './omnio-wire.js';
import {
	EMPTY_QUIET,
	foldQuiet,
	isQuiet,
	type QuietEvent,
	type QuietState,
} from './relay-quiet.js';
import {
	EMPTY_RELAY,
	type RelayEffect,
	type RelayEvent,
	type RelayState,
	relayStep,
} from './relay-step.js';
import { RelayTurns } from './relay-turns.js';
import { SpeechGate } from './speech-gate.js';
import { VoiceLine } from './voice-line.js';

const log = createLogger('os');

/** Omnio gives a tool call 30 s; the person hears "still working on it" well before that */
const HOLD_MS = 12_000;

/** What the person reads when the line breaks; the details go to the log */
const LINE_ERROR = 'Voice had a connection problem.';

export interface OmnioRelayOptions {
	session: WorkspaceSession;
	observer: Observer;
	readKey: () => string | null;
	/** Every voice key is set. Without one the line only hears: nothing on it is answered aloud */
	canTalk: () => boolean;
	transport?: OmnioTransport;
	holdMs?: number;
	clock?: Clock;
}

type VoiceState = Omit<Extract<ServerMessage, { type: 'voice_status' }>, 'type'>;
type Position = { messageIndex: number; playedS: number; done: boolean };

/** One session's voice: audio in and out, the `workspace` tool, and the screen as Omnio reads it. */
export class OmnioRelay {
	private readonly session: WorkspaceSession;
	private readonly observer: Observer;
	private readonly clock: Clock;
	private readonly holdMs: number;
	private readonly line: VoiceLine;
	private readonly mayTalk: () => boolean;
	private readonly turns = new RelayTurns();
	private readonly gate = new SpeechGate();
	private readonly early: EarlyTurns;
	private relay: RelayState = EMPTY_RELAY;
	private quiet: QuietState = EMPTY_QUIET;
	/** The screen this line's Omnio was last told */
	private publishedScreen: string | null = null;
	/** The hold timers of tool calls still waiting for their turn */
	private readonly holds = new Set<() => void>();
	/** The words being heard, and where the person paused between them */
	private hearing: Hearing = EMPTY_HEARING;
	/** The pauses of the utterance whose turn is starting */
	private heardPauses: number[] = [];
	/** The last message Omnio finished hearing: a hearing that only repeats it is not new speech */
	private finishedWords = '';
	private lastHeard = '';
	/** What Jev picked for the last voice turn, for the captions that follow it */
	private lastCall = '';
	/** What the page was last told of voice; it is told again when it comes back */
	private voice: VoiceState = { status: 'off', message: '' };

	constructor({
		session,
		observer,
		readKey,
		canTalk,
		transport,
		holdMs,
		clock,
	}: OmnioRelayOptions) {
		this.session = session;
		this.observer = observer;
		this.clock = clock ?? SYSTEM_CLOCK;
		this.holdMs = holdMs ?? HOLD_MS;
		this.mayTalk = canTalk;
		this.line = new VoiceLine({
			transport: transport ?? OMNIO,
			readKey,
			bodyOf: () =>
				omnioCreateBodyOf({
					// A line that only writes words down is told nothing of what is on screen
					screen: this.canTalk ? session.screen() : null,
					sessionId: session.id,
				}),
			onConnecting: () => {
				this.publishedScreen = null;
				this.status('connecting');
			},
			onOpen: () => {
				// The screen may have moved on since the interaction was created with its first state
				this.publishedScreen = null;

				if (!this.canTalk) {
					this.setMuted(true);
				}

				this.publishState();
				this.status('on');
			},
			onFrame: (data) => this.receive(data),
			onError: () => this.status('error', LINE_ERROR),
			onEnd: () => {
				this.quiet = EMPTY_QUIET;
				this.resetEarly();

				// A line that failed also closes: the reason stays on screen
				if (this.voice.status !== 'error') {
					this.status('off');
				}
			},
		});
		this.early = new EarlyTurns({
			session,
			observer,
			turns: this.turns,
			clock: this.clock,
			moment: () => ({ line: this.line.token, revision: this.hearing.revision }),
			finishedWords: () => this.finishedWords,
			isMuted: () => this.gate.isMuted,
			relay: () => this.relay,
			apply: (event) => this.apply(event),
			tellDone: (request, outcome) => this.tellDone(request, outcome),
		});
	}

	get isOn(): boolean {
		return this.line.isOn;
	}

	/** On, or on its way: a line still connecting bills once it opens. */
	get isLive(): boolean {
		return this.voice.status === 'on' || this.voice.status === 'connecting';
	}

	get canTalk(): boolean {
		return this.mayTalk();
	}

	/** Someone is talking or about to: the person mid-sentence, Omnio speaking, or a reply on its way. */
	get isBusy(): boolean {
		return this.isOn && (!isQuiet(this.quiet, this.clock.now()) || this.turns.isRunning);
	}

	/** Voice wanted, again or for the first time: a page that came back mid-grace hears where it stands. */
	start(): Promise<void> {
		this.repeatStatus();

		return this.line.start();
	}

	/** For a page that just connected: voice may have outlived the one before it. */
	repeatStatus(): void {
		if (this.isLive) {
			this.session.emit({ type: 'voice_status', ...this.voice });
		}
	}

	/** Voice could not start. */
	failed(problem: Pick<VoiceState, 'message' | 'isKeyProblem'>): void {
		this.voice = { status: 'error', ...problem };
		this.session.emit({ type: 'voice_status', ...this.voice });
	}

	stop(reason: string): void {
		if (this.isOn) {
			log.info('voice stopped', { reason });
		}

		this.line.stop();
		this.quiet = EMPTY_QUIET;
		this.resetEarly();

		// Nobody is left to hear a "still working on it"
		for (const cancel of this.holds) {
			cancel();
		}

		this.holds.clear();
		this.status('off');
	}

	/** Every interaction has ended on Omnio's side too, so none is left billing. */
	whenEnded(): Promise<void> {
		return this.line.whenEnded();
	}

	audio(bytes: Uint8Array<ArrayBuffer>): void {
		this.line.sendAudio(bytes);
	}

	userText(text: string): void {
		this.note({ type: 'reply_due' });
		this.line.sendJson({ type: 'user_text', text });
	}

	position({ messageIndex, playedS, done }: Position): void {
		this.note({ type: 'played', done });
		// Omnio rejects a report with the older `message_index`
		this.line.sendJson({
			type: 'position',
			output_index: messageIndex,
			played_s: playedS,
			done,
		});
	}

	/** News, said as an event, the way Omnio hears about clicks. Only call when idle. */
	announce(text: string): void {
		if (!this.canTalk) {
			return;
		}

		// A dictation that ended elsewhere (another pane, a close) must not leave the news unsaid
		this.setMuted(false);
		this.apply({ type: 'announce_sent' });
		this.note({ type: 'reply_due' });
		this.line.sendJson({ type: 'event', source: 'system', content: `Announce: ${text}` });
	}

	/** A click changed the screen: Omnio is told what happened and stops treating the next call as a repeat. */
	clicked(label: string, { done, speech }: { done: boolean; speech: string }): void {
		// A refused click changed nothing: keep the repeat cache, so a held request's retry never runs twice
		if (done) {
			this.apply({ type: 'event_sent' });
			// The click took over the screen: calls that waited for an early turn get a superseded answer
			this.turns.dropClaims();
		}

		if (!this.canTalk) {
			return;
		}

		// A click is answered aloud even in the middle of a dictation (its Send button, most of all)
		this.setMuted(false);
		this.note({ type: 'reply_due' });
		this.line.sendJson({
			type: 'event',
			source: 'user',
			content: `The person clicked: ${label}. ${JSON.stringify({ done, speech })}`,
		});
	}

	/** The screen as Omnio reads it; one identical to the last sent is skipped. */
	publishState(): void {
		if (!this.isOn || !this.canTalk) {
			return;
		}

		const content = compactScreen(this.session.screen());

		if (this.publishedScreen === content) {
			return;
		}

		this.publishedScreen = content;
		this.line.sendJson({ type: 'state', name: 'workspace', content });
	}

	private status(status: VoiceState['status'], message = ''): void {
		this.voice = { status, message };
		this.session.emit({ type: 'voice_status', ...this.voice });
	}

	private receive(data: string): void {
		const frame = omnioFrameOf(data);

		switch (frame.kind) {
			case 'unreadable':
				log.warn('voice frame ignored: unreadable');

				return;
			case 'other': {
				// What we sent was refused and never acted on, so it must show
				const isRejection = frame.type.endsWith('_rejected');

				log[isRejection ? 'warn' : 'debug'](
					isRejection ? 'voice service refused a frame' : 'voice frame ignored',
					{ type: frame.type, reason: frame.reason },
				);

				return;
			}
			case 'message':
				this.onMessage(frame.message);
		}
	}

	private onMessage(message: OmnioMessage): void {
		switch (message.type) {
			case 'user_hearing':
				this.onHearing(`${message.final}${message.nonfinal}`);

				return;
			case 'user_message':
				this.onUserMessage(message.text);

				return;
			case 'tool_call':
				this.apply({
					type: 'tool_call',
					callId: message.call_id,
					request: requestOf(message.arguments),
					turnId: this.session.newId('t'),
					isAhead: this.isHearingNewWords,
				});

				return;
			case 'message_audio':
				if (!this.gate.isMuted) {
					this.note({ type: 'audio', index: message.message_index });
					this.session.emit({
						type: 'voice_audio',
						messageIndex: message.message_index,
						audio: message.audio,
					});
				}

				return;
			case 'message_text_end':
				if (!this.gate.isMuted) {
					this.caption('speaking', { reply: message.text });
				}

				return;
			case 'message_end':
				if (this.gate.letsEndThrough(message.message_index)) {
					this.note({ type: 'message_end' });
					this.session.emit({ type: 'voice_end', messageIndex: message.message_index });
				}

				return;
			case 'message_cancel':
				if (this.gate.letsEndThrough(message.message_index)) {
					this.note({ type: 'message_cancel' });
					this.session.emit({ type: 'voice_cancel', messageIndex: message.message_index });
				}

				return;
			case 'error':
				log.warn('voice service error', { error: message.message || message.error });
		}
	}

	/**
	 * Omnio hears its finished words again as it answers them: those are not new. After a click or on a new line
	 * the last turn is forgotten, so the same words are a new request.
	 */
	private get isHearingNewWords(): boolean {
		const { words } = this.hearing;
		const isTurnKnown = this.relay.fresh !== null || this.relay.answered !== null;

		return words.length > 0 && !(isTurnKnown && isSameRequest(words.join(' '), this.finishedWords));
	}

	private onHearing(heard: string): void {
		this.note({ type: 'heard', text: heard });
		this.hearing = foldHearing(this.hearing, heard, this.clock.now());

		// The words just finished, heard again: they are already in a turn (or in a dictation's text)
		if (heard.trim() === this.finishedWords) {
			return;
		}

		this.early.arm(heard);
		this.caption('listening', { heard });
	}

	private onUserMessage(text: string): void {
		// Decided when the words land: what Omnio answers to dictated words, and to the start word that opens a
		// dictation, is not said; a command among them unmutes when it is answered
		this.setMuted(this.session.isDictating || this.session.opensDictation(text));
		this.finishedWords = text.trim();
		this.lastCall = '';
		this.heardPauses = this.hearing.pauses;
		this.hearing = finishHearing(this.hearing);
		this.early.finishUtterance();
		this.note({ type: 'heard', text: '' });
		this.note({ type: 'reply_due' });
		this.apply({
			type: 'user_message',
			text,
			turnId: this.session.newId('t'),
			isDictated: this.session.isDictating || this.session.opensDictation(text),
		});
	}

	private setMuted(isMuted: boolean): void {
		this.gate.set(isMuted || !this.canTalk, this.quiet.speakingIndex);
	}

	/**
	 * A reply's caption keeps the words it answers. A hearing shows only what is being heard now: an empty one
	 * (the start of the next sentence) never brings the last words back.
	 */
	private caption(
		phase: 'listening' | 'thinking' | 'speaking',
		{ heard = '', reply = '' }: { heard?: string; reply?: string },
	): void {
		if (heard) {
			this.lastHeard = heard;
		}

		this.session.emit({
			type: 'turn',
			turnId: 'voice',
			phase,
			heard: phase === 'listening' ? heard : this.lastHeard,
			reply,
			via: 'transcript',
			call: phase === 'speaking' ? this.lastCall : '',
		});
	}

	private note(event: QuietEvent): void {
		this.quiet = foldQuiet(this.quiet, event, this.clock.now());
	}

	private apply(event: RelayEvent): void {
		const { state, effects } = relayStep(this.relay, event);

		this.relay = state;

		for (const effect of effects) {
			this.run(effect);
		}
	}

	private run(effect: RelayEffect): void {
		switch (effect.type) {
			case 'start_turn': {
				const { turnId, text, source } = effect;
				const pauses = this.heardPauses;

				this.heardPauses = [];
				this.caption('thinking', { heard: text });
				void this.runTurn({
					turnId,
					text,
					turn: this.observer.say({ text, source, turnId, pauses }),
					isHeard: source === 'transcript',
				});

				return;
			}
			case 'run_kept': {
				const { turnId, earlyTurnId, text } = effect;
				const kept = this.observer.takeKept(earlyTurnId);

				this.caption('thinking', { heard: text });
				void this.runTurn({
					turnId,
					text,
					// Lost to a reconnect or a stop in between: decided afresh
					turn: kept
						? this.observer.sayKept(kept, text, turnId)
						: this.observer.say({ text, source: 'transcript', turnId }),
					isHeard: true,
				});

				return;
			}
			case 'claim':
				this.turns.claim(effect.turnId);

				return;
			case 'drop_claim':
				this.observer.takeKept(effect.earlyTurnId);
				this.turns.dropClaim(effect.turnId);

				return;
			case 'resolve_with_early': {
				const outcome = this.turns.finishedAs(effect.earlyTurnId);

				if (outcome) {
					this.turns.settle(effect.turnId, outcome);
				}

				return;
			}
			case 'drop_early':
				this.early.replaced(effect);

				return;
			case 'answer_call':
				this.early.answeredByCall(effect.turnId);
				void this.answer(effect.callId, effect.turnId);

				return;
			// Omnio asking again after a hold ran out waits for the same turn; it never runs it twice
			case 'answer_cached':
				void this.answer(effect.callId, effect.turnId);
		}
	}

	/** A final turn: its outcome is kept for tool calls, and it unmutes when it answered a command. */
	private async runTurn({
		turnId,
		text,
		turn,
		isHeard,
	}: {
		turnId: string;
		text: string;
		turn: Promise<TurnOutcome>;
		isHeard: boolean;
	}): Promise<void> {
		this.turns.track(turnId, turn);
		const outcome = await turn;

		if (isHeard) {
			this.lastCall = outcome.call;

			// Answered aloud: a command that ended the dictation, and one that ran beside it. Words taken as
			// text are not
			if (!isUnspoken(outcome)) {
				this.setMuted(false);
			}
		}

		this.early.afterTurn(turnId, text, outcome);
		this.turns.settle(turnId, outcome);
		// Only a call that ran ahead of its words is waited for here. Refused, or asked for what only the
		// person's own words can give, the words get their own try
		this.apply({
			type: 'early_finished',
			turnId,
			result:
				outcome.status === 'done' || outcome.status === 'needs_confirmation' ? 'acted' : 'dropped',
		});
	}

	/** Omnio hears what the workspace did for these words: the screen first, then the event that names it. */
	private tellDone(request: string, { speech }: Outcome): void {
		this.publishState();
		this.line.sendJson(workspaceDoneEvent(request, speech));
		this.note({ type: 'reply_due' });
	}

	private resetEarly(): void {
		this.turns.dropClaims();
		this.relay = EMPTY_RELAY;
		this.early.reset();
	}

	/** Holds the tool result until the observer finishes, but never longer than the hold limit. */
	private async answer(callId: string, turnId: string): Promise<void> {
		const { promise: heldTooLong, resolve } = Promise.withResolvers<null>();
		const cancel = this.clock.after(this.holdMs, () => resolve(null));

		this.holds.add(cancel);
		const turn = await Promise.race([this.turns.outcomeOf(turnId), heldTooLong]);

		cancel();
		this.holds.delete(cancel);
		this.sendToolResult(
			callId,
			turn ?? refused('STILL_RUNNING', SPOKEN.stillRunning),
			turn?.readsPanes ?? false,
		);
		this.publishState();
	}

	private sendToolResult(callId: string, outcome: Outcome, readsPanes: boolean): void {
		const texts = readsPanes ? this.session.paneTexts() : [];

		if (outcome.status === 'captured') {
			// Nothing is said back to a piece of dictation. A captured answer from the cache after the dictation
			// ended (a command ended it) mutes nothing
			this.setMuted(this.session.isDictating);
		} else {
			if (outcome.status !== 'superseded') {
				this.setMuted(false);
			}

			this.note({ type: 'reply_due' });
		}

		this.line.sendJson({
			type: 'tool_result',
			call_id: callId,
			result: toToolResult(outcome, this.session.screen(), texts),
		});
	}
}
