import { createLogger } from '../../log.js';
import type { ServerMessage } from '../../shared/os-protocol.js';
import { type Clock, SYSTEM_CLOCK } from '../clock.js';
import { CONTINUES_MS } from '../message-hold.js';
import type { Observer, TurnOutcome } from '../observer.js';
import { VOICE_OS_ASSISTANT } from '../providers/assistant.js';
import { listeningCommandOf } from '../rules/listening.js';
import {
	CAPTURED,
	isShown,
	isSilent,
	quietensReply,
	type Outcome,
	refused,
	SPOKEN,
} from '../session/outcome.js';
import type { MessagePane, WorkspaceSession } from '../session/session.js';
import type { WordSlot } from '../word-order.js';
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
	HEARING_STALE_MS,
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
import { DroppedWords } from './dropped-words.js';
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

/** Final words that wait for an early turn: what they were, their place in the order, whom they were said to. */
interface ClaimedWords {
	text: string;
	slot: WordSlot;
	pane: MessagePane | null;
	/** The early turn they wait for */
	earlyTurnId: string;
}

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
	/** Its words went on from the ones before them with no pause */
	private isRest = false;
	/** The last message Omnio finished hearing: a hearing that only repeats it is not new speech */
	private finishedWords = '';
	/**
	 * News came since the last words, then speech that is not just them: they may be said again. Omnio repeating
	 * them hears them whole, a person starts with the first
	 */
	private sinceNews: 'none' | 'news' | 'speech' = 'none';
	private lastHeard = '';
	/** When something new was last heard, and whether what is being heard went on from it with no pause */
	private newWordsAt = Number.NEGATIVE_INFINITY;
	private isContinued = false;
	private isUtteranceNew = true;
	/** The turn of the last words heard: only its outcome may quieten what Omnio says next */
	private heardTurn = '';
	/** Quiet because the last words went to a pane, or the screen answered them, until something else is said */
	private isQuietAfterAnswer = false;
	private readonly claimed = new Map<string, ClaimedWords>();
	/** Turns whose tool call was answered with nothing before they ran: what comes of them has to be told */
	private readonly owed = new Set<string>();
	/** Such a call ended before its words landed: they are the next ones */
	private isNextOwed = false;
	/** The last words were typed: the call that comes of them is all there is */
	private isTypedLast = false;
	private isForDictation = false;
	/** The last words were said while paused: a call that comes of them does nothing */
	private isLastIgnored = false;
	private readonly dropped = new DroppedWords();
	/** The dictation is still open, and its cancel is on its way */
	private isCancelling = false;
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
					screen: this.canTalk ? session.observedScreen() : null,
					sessionId: session.id,
					assistant: VOICE_OS_ASSISTANT,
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

	/** Not on a line that only writes words down: a key is missing, or the mic opened it for one message. */
	get canTalk(): boolean {
		return this.mayTalk() && !this.isForDictation;
	}

	get hasTalkKeys(): boolean {
		return this.mayTalk();
	}

	/** Holds until voice is asked for again: words heard last may still be in a turn once the line is closed. */
	limitToDictation(isForDictation: boolean): void {
		this.isForDictation = isForDictation;
	}

	/** Someone is talking or about to: the person mid-sentence, Omnio speaking, or a reply on its way. */
	get isBusy(): boolean {
		return this.isOn && (!isQuiet(this.quiet, this.clock.now()) || this.turns.isRunning);
	}

	/** Voice wanted, again or for the first time: a page that came back mid-grace hears where it stands. */
	start(): Promise<void> {
		this.repeatStatus();

		if (!this.isLive) {
			this.session.setPaused(false);
		}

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
		this.session.setPaused(false);
	}

	/** Every interaction has ended on Omnio's side too, so none is left billing. */
	whenEnded(): Promise<void> {
		return this.line.whenEnded();
	}

	audio(bytes: Uint8Array<ArrayBuffer>): void {
		this.line.sendAudio(bytes);
	}

	userText(text: string): void {
		// What Omnio makes of these is heard, whatever was dropped before them
		if (this.dropped.isCallFor([])) {
			this.dropped.clear();
			this.setMuted(false);
		}

		this.note({ type: 'reply_due' });
		this.isTypedLast = true;
		// Answered next, so the news is no longer the last thing said
		this.sinceNews = 'none';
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
		this.sendNews(`Announce: ${text}`);
	}

	/** A line of the session on screen, said in full on its behalf. Only call when idle. */
	sayLine(text: string): void {
		this.sendNews(`The session says: ${text}`);
	}

	private sendNews(content: string): void {
		if (!this.canTalk) {
			return;
		}

		// A dictation that ended elsewhere (another pane, a close) must not leave the news unsaid
		this.setMuted(false);
		this.apply({ type: 'announce_sent' });
		// What was heard before it is no part of what is said next
		this.hearing = finishHearing(this.hearing);
		this.sinceNews = 'news';
		this.note({ type: 'reply_due' });
		this.line.sendJson({ type: 'event', source: 'system', content });
	}

	/** A click changed the screen: Omnio is told what happened and stops treating the next call as a repeat. */
	clicked(
		label: string,
		{ done, speech, isSeen = false }: { done: boolean; speech: string; isSeen?: boolean },
	): void {
		// A refused click changed nothing: keep the repeat cache, so a held request's retry never runs twice
		if (done) {
			this.apply({ type: 'event_sent' });
			// The click took over the screen: calls that waited for an early turn get a superseded answer
			this.turns.dropClaims();
			this.runClaimedLate();
		}

		if (!this.canTalk || this.isPaused) {
			return;
		}

		// Told of a click right after news, Omnio says the news again; the screen shows what the click did
		if (done && (isSeen || this.sinceNews === 'news')) {
			log.info('click not told', { reason: isSeen ? 'shown' : 'right after news' });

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

		const content = compactScreen(this.session.observedScreen());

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
				if (this.isForNobody) {
					this.ignoreCall(message.call_id, requestOf(message.arguments));

					return;
				}

				this.apply({
					type: 'tool_call',
					callId: message.call_id,
					request: requestOf(message.arguments),
					turnId: this.session.newId('t'),
					isAhead: this.isHearingNewWords,
					heard: this.hearing.words.join(' '),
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

		const isRepeat =
			isTurnKnown &&
			this.sinceNews !== 'speech' &&
			isSameRequest(words.join(' '), this.finishedWords);

		return words.length > 0 && !isRepeat;
	}

	private onHearing(heard: string): void {
		this.note({ type: 'heard', text: heard });
		this.hearing = foldHearing(this.hearing, heard, this.clock.now());

		if (this.sinceNews === 'news' && heard.trim() && !isSameRequest(heard, this.finishedWords)) {
			this.sinceNews = 'speech';
		}

		// Paused, what is said is not even shown
		if (this.isPaused) {
			return;
		}

		// The words just finished, heard again: they are already in a turn (or in a dictation's text)
		if (heard.trim() === this.finishedWords) {
			return;
		}

		if (this.isDropping) {
			if (heard.trim()) {
				this.dropped.heard(this.clock.now());
			}

			return;
		}

		if (heard.trim()) {
			this.isTypedLast = false;
			this.noteNewWords();

			// What is said about new words is to be heard, and they may run early
			if (this.isQuietAfterAnswer) {
				this.setMuted(false);
			}
		}

		this.early.arm(heard);
		const { heldText } = this.observer;

		this.caption('listening', { heard: heldText && heard.trim() ? `${heldText} ${heard}` : heard });
	}

	private noteNewWords(): void {
		const now = this.clock.now();

		if (this.isUtteranceNew) {
			this.isUtteranceNew = false;
			this.isContinued = now - this.newWordsAt < CONTINUES_MS;
		}

		this.newWordsAt = now;
		this.observer.stillHearing();
	}

	/** A dictation the person opened meanwhile takes its words all the same. */
	private get isPaused(): boolean {
		return this.session.isPaused && !this.session.isDictating;
	}

	/** A dictation dropped by a click takes the words still being heard with it: they are no request. */
	dropHearing(cancelled: Promise<unknown>): void {
		const now = this.clock.now();
		// Words left from a cough long ago are not being said
		const isHearing = this.isHearingNewWords && now - this.hearing.changedAt < HEARING_STALE_MS;

		this.dropped.drop(isHearing, now);
		this.isCancelling = true;
		void cancelled.finally(() => {
			this.isCancelling = false;
		});
		// A guess about to run on what was heard so far is let go
		this.hearing = { ...this.hearing, revision: this.hearing.revision + 1 };
	}

	/** Unless another dictation is open by now: it takes them. */
	private get isDropping(): boolean {
		const isTaken = this.session.isDictating && !this.isCancelling;

		return !isTaken && this.dropped.isExpected(this.clock.now());
	}

	/** A call Omnio makes about words nobody is to act on. What was typed since is not among them. */
	private get isForNobody(): boolean {
		const isDropped = this.isDropping || this.dropped.isCallFor(this.hearing.words);

		return (
			(isDropped && !this.isTypedLast) ||
			(this.isPaused && (this.isLastIgnored || this.isHearingNewWords))
		);
	}

	/** Words said while paused: for nobody, and nothing Omnio makes of them is said. */
	private ignoreWords(text: string): void {
		this.setMuted(true);
		this.finishedWords = text.trim();
		this.heardPauses = [];
		this.hearing = finishHearing(this.hearing);
		this.early.finishUtterance();
		this.note({ type: 'heard', text: '' });
		this.isTypedLast = false;
		this.isNextOwed = false;
		this.isLastIgnored = true;
	}

	private ignoreCall(callId: string, request: string): void {
		// Ahead of its words, which are what is heeded: their turn has to be told of then
		const isSaidAgain = !this.isPaused && !this.isDropping && this.hearing.words.length > 0;

		this.isNextOwed =
			isSaidAgain || (!this.isLastIgnored && listeningCommandOf(request) === 'listen');
		this.line.sendJson({
			type: 'tool_result',
			call_id: callId,
			result: toToolResult(CAPTURED, this.session.observedScreen(), []),
		});
	}

	private onUserMessage(text: string): void {
		if (this.isDropping) {
			const { isTypedLast } = this;

			this.ignoreWords(text);
			this.dropped.land(text);

			// Omnio may still be answering what was typed after them
			if (isTypedLast) {
				this.isTypedLast = true;
				this.setMuted(false);
			}

			return;
		}

		this.dropped.clear();
		const isText = this.session.isDictating || this.session.opensDictation(text);
		const command = this.canTalk && !isText ? listeningCommandOf(text) : null;

		if (command) {
			this.session.setPaused(command === 'stop');
		} else if (this.isPaused) {
			this.ignoreWords(text);

			return;
		}

		this.isLastIgnored = false;
		// Decided when the words land: what Omnio answers to dictated words, and to the start word that opens a
		// dictation, is not said; a command among them unmutes when it is answered
		this.setMuted(isText);
		this.finishedWords = text.trim();
		this.sinceNews = 'none';
		this.lastCall = '';
		this.heardPauses = this.hearing.pauses;
		this.isRest = this.isContinued;
		this.isContinued = false;
		this.isUtteranceNew = true;
		this.hearing = finishHearing(this.hearing);
		this.early.finishUtterance();
		this.note({ type: 'heard', text: '' });
		this.note({ type: 'reply_due' });
		this.heardTurn = this.session.newId('t');
		this.isTypedLast = false;

		if (this.isNextOwed) {
			this.isNextOwed = false;
			this.owed.add(this.heardTurn);
		}

		this.apply({
			type: 'user_message',
			text,
			turnId: this.heardTurn,
			isDictated: isText,
		});
	}

	private setMuted(isMuted: boolean): void {
		this.isQuietAfterAnswer = false;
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
				const { turnId, text, source, isAhead } = effect;
				const pauses = this.heardPauses;

				const { isRest } = this;

				this.heardPauses = [];
				this.isRest = false;
				this.caption('thinking', { heard: text });
				void this.runTurn({
					turnId,
					text,
					turn: this.observer.say({
						text,
						source,
						turnId,
						pauses,
						slot: this.takeClaimed(turnId)?.slot,
						isTyped: source === 'model_request' && this.isTypedLast,
						isAhead: isAhead === true,
						isContinued: source === 'transcript' && isRest,
					}),
					isHeard: source === 'transcript',
				});

				return;
			}
			case 'run_kept': {
				const { turnId, earlyTurnId, text } = effect;
				const kept = this.observer.takeKept(earlyTurnId);
				const slot = this.takeClaimed(turnId)?.slot;

				this.caption('thinking', { heard: text });
				void this.runTurn({
					turnId,
					text,
					// Lost to a reconnect or a stop in between: decided afresh
					turn: kept
						? this.observer.sayKept(kept, text, turnId, slot)
						: this.observer.say({ text, source: 'transcript', turnId, slot }),
					isHeard: true,
				});

				return;
			}
			case 'claim':
				this.turns.claim(effect.turnId);
				// Claimed as they are heard: the words just finished are the ones that wait
				this.claimed.set(effect.turnId, {
					text: this.finishedWords,
					slot: this.observer.reserveSlot(),
					pane: this.session.messagePane,
					earlyTurnId: this.relay.early?.turnId ?? '',
				});

				return;
			case 'drop_claim': {
				this.observer.takeKept(effect.earlyTurnId);
				const early = this.turns.finishedAs(effect.earlyTurnId);

				this.turns.dropClaim(effect.turnId);
				void this.runLate(
					effect.turnId,
					early?.status === 'superseded' && early.awaitsWords === true,
				);

				return;
			}
			case 'resolve_with_early': {
				const outcome = this.turns.finishedAs(effect.earlyTurnId);

				this.takeClaimed(effect.turnId)?.slot.release();

				if (outcome) {
					this.turns.settle(effect.turnId, outcome);
				}

				return;
			}
			case 'drop_early':
				this.early.replaced(effect);

				return;
			case 'answer_call':
				this.owed.delete(effect.turnId);
				this.early.answeredByCall(effect.turnId);
				void this.answer(effect.callId, effect.turnId);

				return;
			// Omnio asking again after a hold ran out waits for the same turn; it never runs it twice
			case 'answer_cached':
				void this.answer(effect.callId, effect.turnId);
		}
	}

	private takeClaimed(turnId: string): ClaimedWords | null {
		const words = this.claimed.get(turnId) ?? null;

		this.claimed.delete(turnId);

		return words;
	}

	/**
	 * Words whose turn went to newer ones, or to a click: said to a pane, or left to them by a call
	 * (`isAwaited`), they still get one of their own.
	 */
	private async runLate(turnId: string, isAwaited = false): Promise<void> {
		const words = this.takeClaimed(turnId);

		if (!words || (!words.pane && !isAwaited)) {
			words?.slot.release();

			return;
		}

		const { text, slot, pane, earlyTurnId } = words;
		// Already under way when its claim went: what it does is done once
		const { status } = await this.turns.outcomeOf(earlyTurnId);

		if (status === 'done' || status === 'needs_confirmation') {
			slot.release();

			return;
		}

		// Said to another pane than the one that would get them now
		if (pane && pane.paneId !== this.session.messagePane?.paneId) {
			slot.release();
			this.session.keepWords(pane.args, text);
			this.tellDone(text, refused('STALE_ACTION', SPOKEN.keptAside(SPOKEN.notSent)));

			return;
		}

		this.owed.add(turnId);
		void this.runTurn({
			turnId,
			text,
			turn: this.observer.sayLate(text, turnId, slot),
			isHeard: true,
		});
	}

	private runClaimedLate(): void {
		for (const turnId of [...this.claimed.keys()]) {
			void this.runLate(turnId);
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
		const heardAtStart = this.heardTurn;
		const outcome = await turn;

		if (isHeard) {
			this.lastCall = outcome.call;

			// Answered aloud: a command that ended the dictation, and one that ran beside it. Words taken as
			// text are not
			if (!isSilent(outcome)) {
				this.setMuted(false);
			}

			// Newer words may already have their answer coming: that one is to be heard
			if (quietensReply(outcome) && turnId === this.heardTurn) {
				this.setMuted(true);
				this.isQuietAfterAnswer = true;
				this.note({ type: 'delivered' });
			}

			// Omnio may never ask about it: a call that comes with newer words is theirs
			if (isShown(outcome)) {
				this.apply({ type: 'turn_told', turnId, request: text });
			}
		}

		if (this.owed.delete(turnId) && !isSilent(outcome)) {
			this.tellDone(text, outcome);
			this.apply({ type: 'turn_told', turnId, request: text });
		}

		// A call in Omnio's own wording did nothing, and said so: no other answer is coming for the words
		// it was about
		const isAwaited = outcome.status === 'superseded' && outcome.awaitsWords === true;
		const isLeftToWords =
			isAwaited || (outcome.status === 'superseded' && this.session.messagePane !== null);

		if (!isHeard && isLeftToWords) {
			if (this.heardTurn === heardAtStart) {
				this.isNextOwed = isAwaited || this.relay.early?.isCall === true;
			} else {
				this.owed.add(this.heardTurn);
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

	/** Words Omnio was told had gone did not: why, and where they are now, is said. */
	tellUnsent(text: string, outcome: Outcome): void {
		this.setMuted(false);
		this.tellDone(text, outcome);
	}

	private resetEarly(): void {
		// Nothing more is heard on this line: what was said goes as it is
		void this.observer.releaseHeld();
		this.turns.dropClaims();
		this.owed.clear();
		this.isNextOwed = false;
		this.isTypedLast = false;
		// The next line's Omnio never said the news
		this.sinceNews = 'none';
		// What was heard on the line that ended never lands on the next
		this.dropped.clear();
		this.hearing = finishHearing(this.hearing);
		this.relay = EMPTY_RELAY;
		this.early.reset();
		this.runClaimedLate();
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
		} else if (!quietensReply(outcome)) {
			if (outcome.status !== 'superseded') {
				this.setMuted(false);
			}

			this.note({ type: 'reply_due' });
		}

		this.line.sendJson({
			type: 'tool_result',
			call_id: callId,
			result: toToolResult(outcome, this.session.observedScreen(), texts),
		});
	}
}
