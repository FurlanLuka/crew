import { createLogger } from '../log.js';
import type { Args, TurnSource } from '../shared/os-protocol.js';
import { type Clock, SYSTEM_CLOCK } from './clock.js';
import { type HeldMessage, MessageHold } from './message-hold.js';
import type { HaikuClient } from './providers/haiku.js';
import type { JevClient } from './providers/jev.js';
import { ProviderKeyError } from './providers/provider-key.js';
import type { Candidate } from './rules/candidates.js';
import { isOwnWords } from './rules/decide.js';
import type { DirectTarget } from './rules/direct.js';
import { listeningCommandOf } from './rules/listening.js';
import { commandOf } from './session/command.js';
import {
	CAPTURED,
	codeOf,
	DELIVERED,
	done,
	isTaken,
	isShown,
	isUnspoken,
	type Outcome,
	refused,
	SPOKEN,
	SUPERSEDED,
} from './session/outcome.js';
import type { MessagePane, WorkspaceSession } from './session/session.js';
import { type ChosenRun, TurnDecider, UndecidedError } from './turn-decider.js';
import { verdictOf } from './voice/early-turn.js';
import { WordOrder, type WordSlot } from './word-order.js';

const log = createLogger('os');

export type TurnOutcome = Outcome & {
	turnId: string;
	/** What Jev picked and how sure it was, as the caption shows it; empty when Jev was not asked */
	call: string;
	/** It answered a question about the screen: what the panes hold as text goes with its result */
	readsPanes: boolean;
};

export interface ObserverOptions {
	session: WorkspaceSession;
	jev: JevClient;
	haiku: HaikuClient;
	confMin: number;
	/** True when no voice is on: typed turns need the server to compose replies the voice would otherwise say */
	compose: () => boolean;
	/** Whether words from there may be a request; else they are only written down */
	canTalk: (source: TurnSource) => boolean;
	clock?: Clock;
	/** How long words for a pane wait for more of them; 0 sends each utterance as it ends */
	messageHoldMs?: number;
	/** Words taken as a message did not go after all: nobody waits for that turn's answer any more */
	onUnsent?: (text: string, outcome: Outcome) => void;
	/** Where "add a debug note" goes */
	saveNote?: (note: string) => void;
}

/** What an early turn decided but did not run. */
export interface KeptDecision extends ChosenRun {
	/** The step count it was decided on: a screen that moved since needs a new decision */
	steps: number;
}

/**
 * How a turn decides. An early turn decides on words that may still change: it leaves no question behind,
 * acts only when its decision is safe to act on now, and otherwise keeps it. A kept one runs that decision
 * now that the final words matched. A late one is for words said before something that is on screen by now: a
 * dictation opened since does not take them.
 */
type TurnMode =
	| { kind: 'final' }
	| { kind: 'early' }
	| { kind: 'late' }
	| { kind: 'kept'; decision: KeptDecision };

interface TurnContext {
	text: string;
	source: TurnSource;
	turnId: string;
	/** Heard speech: the word counts after which the person paused */
	pauses: number[];
	mode: TurnMode;
	/** Its place among the utterances; early turns and a model's own requests have none */
	slot: WordSlot | null;
	isTyped?: boolean;
	isAhead?: boolean;
	isContinued?: boolean;
}

interface SayParams {
	text: string;
	source: TurnSource;
	/** The voice relay's own, so its caption and its tool call stay together */
	turnId?: string;
	pauses?: number[];
	/** Reserved when the words were heard; left out, the turn takes the next one */
	slot?: WordSlot | undefined;
	/** A model's request made of typed words, not of heard ones */
	isTyped?: boolean;
	/** A model's request made while the words it is about are still being heard */
	isAhead?: boolean;
	/** Heard with no pause after the words before: the same speech, cut in two */
	isContinued?: boolean;
}

interface Attempt {
	outcome: Outcome;
	call: string;
	readsPanes: boolean;
	/** Failed before anyone knew what the words were */
	isUndecided?: boolean;
}

const attemptOf = (outcome: Outcome, call = ''): Attempt => ({ outcome, call, readsPanes: false });

const FINAL: TurnMode = { kind: 'final' };

/**
 * Turns a request into one workspace operation. Owns the turn state: which turn is the latest, how many are
 * in flight, and the order dictated words go in.
 */
export class Observer {
	private readonly session: WorkspaceSession;
	private readonly decider: TurnDecider;
	private readonly options: ObserverOptions;
	private readonly clock: Clock;
	/** The latest turn to begin; one before it that has not dispatched yet is superseded, messages aside */
	private turnSeq = 0;
	/** Turns between "heard" and "answered", Jev and Haiku included */
	private inFlight = 0;
	private kept: { turnId: string; decision: KeptDecision } | null = null;
	/** Utterances for a dictation run one at a time, in the order they were said, so the text keeps it */
	private dictationQueue: Promise<unknown> = Promise.resolve();
	/** Turns in that queue: words said right after a start word wait for it to open the field */
	private dictationTurns = 0;
	private readonly order = new WordOrder();
	private readonly hold: MessageHold;

	constructor(options: ObserverOptions) {
		this.options = options;
		this.session = options.session;
		this.clock = options.clock ?? SYSTEM_CLOCK;
		this.hold = new MessageHold({
			clock: this.clock,
			holdMs: options.messageHoldMs ?? 0,
			isDeciding: () => this.inFlight > 0,
			send: (message, how) => this.sendHeld(message, how),
		});
		this.decider = new TurnDecider({
			session: options.session,
			jev: options.jev,
			haiku: options.haiku,
			confMin: options.confMin,
			now: this.clock.now,
		});
	}

	/** A turn is between "heard" and "answered", or words wait for more: announcements wait meanwhile. */
	get isTurning(): boolean {
		return this.inFlight > 0 || this.heldText !== '';
	}

	/** What was said to the pane on screen and has not gone yet. */
	get heldText(): string {
		return this.hold.text;
	}

	/** The person is still talking: what they said so far waits for the rest. */
	stillHearing(): void {
		this.hold.heard();
	}

	/** Nothing more is coming, or something else is about to happen: what was said goes first. */
	releaseHeld(how?: { keepsScreen: boolean }): Promise<void> {
		return this.hold.release(how);
	}

	get hasStandingAsk(): boolean {
		return this.decider.hasStandingAsk;
	}

	/** The next place in the order things were said, for words whose turn starts later. */
	reserveSlot(): WordSlot {
		return this.order.reserve();
	}

	/** One request, heard or typed. */
	say({
		text,
		source,
		turnId,
		pauses = [],
		slot,
		isTyped,
		isAhead,
		isContinued,
	}: SayParams): Promise<TurnOutcome> {
		return this.start({
			text,
			source,
			turnId: turnId ?? this.session.newId('t'),
			pauses,
			mode: FINAL,
			slot: slot ?? (source === 'transcript' ? this.order.reserve() : null),
			...(isTyped ? { isTyped } : {}),
			...(isAhead ? { isAhead } : {}),
			...(isContinued ? { isContinued } : {}),
		});
	}

	/** Words whose own turn begins only now, after newer ones or a click. */
	sayLate(text: string, turnId: string, slot: WordSlot): Promise<TurnOutcome> {
		return this.start({
			text,
			source: 'transcript',
			turnId,
			pauses: [],
			mode: { kind: 'late' },
			slot,
		});
	}

	/**
	 * Words still being heard, settled. A decision kept for the final words is taken with `takeKept`; a kept or
	 * dropped one ends the turn as superseded.
	 */
	sayEarly(text: string, turnId: string): Promise<TurnOutcome> {
		return this.start({
			text,
			source: 'transcript',
			turnId,
			pauses: [],
			mode: { kind: 'early' },
			slot: null,
		});
	}

	/** A decision an early turn kept, run as the final words' turn. */
	sayKept(
		decision: KeptDecision,
		text: string,
		turnId: string,
		slot: WordSlot = this.order.reserve(),
	): Promise<TurnOutcome> {
		return this.start({
			text,
			source: 'transcript',
			turnId,
			pauses: [],
			mode: { kind: 'kept', decision },
			slot,
		});
	}

	hasKept(turnId: string): boolean {
		return this.kept?.turnId === turnId;
	}

	/** The decision that early turn kept, once. */
	takeKept(turnId: string): KeptDecision | null {
		if (this.kept?.turnId !== turnId) {
			return null;
		}

		const { decision } = this.kept;

		this.kept = null;

		return decision;
	}

	private async start(turn: TurnContext): Promise<TurnOutcome> {
		this.inFlight += 1;

		try {
			// Where words can be messages, what was said first is done first: it may open the pane the next
			// words are for, and each is decided on the screen it was left with
			if (turn.slot && this.session.messagePane) {
				await turn.slot.before;
			}

			// Counted once its wait is over: until then it takes over from nothing
			const myTurn = ++this.turnSeq;

			return await this.run(turn, () => this.turnSeq === myTurn);
		} finally {
			this.inFlight -= 1;
			turn.slot?.release();
		}
	}

	private async run(turn: TurnContext, isLatest: () => boolean): Promise<TurnOutcome> {
		const { text, source, turnId, mode } = turn;
		const startedAt = this.clock.now();
		const isHeard = source === 'transcript';

		if (!isHeard) {
			this.caption(turn, { phase: 'thinking' });
		}

		log.info('turn started', { turnId, source, mode: mode.kind });
		const spokenTo = isHeard && mode.kind !== 'early' ? this.session.messagePane : null;
		const attempt: Attempt = await this.attempt(turn, isLatest).catch((error: unknown) => ({
			...attemptOf(this.failureOf(error, turnId)),
			isUndecided: error instanceof UndecidedError,
		}));
		const { call, readsPanes } = attempt;
		const isUndecided = attempt.isUndecided === true || codeOf(attempt.outcome) === 'JEV_FAILED';
		const outcome =
			spokenTo && isUndecided
				? this.keepUndecided(attempt.outcome, spokenTo, text)
				: attempt.outcome;

		// Dictated words are not a request either: later turns must not read them as one
		if (!isUnspoken(outcome)) {
			this.decider.remember(text);

			if (!isHeard) {
				this.caption(turn, { phase: 'speaking', reply: outcome.speech, call });
			}
		}

		if (outcome.status === 'delivered' && this.heldText) {
			// Shown until they go
			this.caption(turn, { phase: 'thinking', heard: this.heldText, call });
		} else if (isTaken(outcome) || (isHeard && isShown(outcome))) {
			// The words are in the field or on their way, or the screen is the answer: no reply is coming to end
			// the caption that showed them
			this.caption(turn, { phase: 'idle', heard: '', call });
		}

		log.info('turn finished', {
			turnId,
			status: outcome.status,
			code: codeOf(outcome),
			isShown: isShown(outcome),
			ms: this.clock.now() - startedAt,
		});

		return { ...outcome, turnId, call, readsPanes };
	}

	/** Nobody knows if they were a message: they are not lost, whichever they were. */
	private keepUndecided(outcome: Outcome, { args }: MessagePane, text: string): Outcome {
		this.session.keepWords(args, text);

		return outcome.status === 'refused'
			? { ...outcome, speech: SPOKEN.keptInBox(outcome.speech) }
			: outcome;
	}

	private failureOf(thrown: unknown, turnId: string): Outcome {
		const error = thrown instanceof UndecidedError ? thrown.cause : thrown;

		log.error('turn failed', { turnId, error: String(error) });

		return error instanceof ProviderKeyError
			? refused('KEY_REFUSED', SPOKEN.keyProblem(error))
			: refused('TURN_FAILED', SPOKEN.notWorkedOut);
	}

	private caption(
		{ turnId, text, source }: TurnContext,
		{
			phase,
			heard = text,
			reply = '',
			call = '',
		}: {
			phase: 'thinking' | 'speaking' | 'idle';
			heard?: string;
			reply?: string;
			call?: string;
		},
	): void {
		this.session.emit({ type: 'turn', turnId, phase, heard, reply, via: source, call });
	}

	private async attempt(turn: TurnContext, isLatest: () => boolean): Promise<Attempt> {
		const { text, source, turnId, mode } = turn;

		if (mode.kind === 'kept') {
			// A message knows whom it is for: the session refuses it when that pane is gone
			if (mode.decision.message || mode.decision.steps === this.session.steps) {
				return this.dispatch(mode.decision, turn, isLatest);
			}

			log.info('kept decision is stale: deciding again', { turnId });
		}

		const taken = mode.kind === 'late' ? null : await this.dictate(turn);

		if (taken) {
			return attemptOf(taken);
		}

		if (!this.options.canTalk(source)) {
			return attemptOf(this.withoutKeys(turn));
		}

		const listening = this.listening(turn);

		if (listening) {
			return attemptOf(listening);
		}

		const continued = this.continuedTarget(turn);

		if (continued) {
			await this.hold.add({ target: continued, text, turnId });

			return attemptOf(DELIVERED);
		}

		const decided = await this.decider.decide({
			text,
			source,
			turnId,
			isLatest,
			basis: mode.kind === 'early' ? 'early' : 'request',
			...(turn.isTyped ? { isTyped: true } : {}),
			...(turn.isAhead ? { isAhead: true } : {}),
		});

		if (decided.kind === 'outcome') {
			// Unsupported, refused or a failure: the final words decide again, and only they answer
			return attemptOf(mode.kind === 'early' ? SUPERSEDED : decided.outcome, decided.call);
		}

		const isOvertaken = !isLatest() && !decided.message;

		if (isOvertaken || (mode.kind === 'early' && this.keepsForLater(decided, turnId))) {
			return attemptOf(SUPERSEDED, decided.call);
		}

		return this.dispatch(decided, turn, isLatest);
	}

	/** "Stop listening" and "listen": the relay did it as the words landed, so here it is only answered. */
	private listening({ text, source, mode }: TurnContext): Outcome | null {
		const command =
			source === 'transcript' || source === 'model_request' ? listeningCommandOf(text) : null;

		if (!command) {
			return null;
		}

		if (mode.kind === 'early') {
			return SUPERSEDED;
		}

		if (source === 'model_request') {
			this.session.setPaused(command === 'stop');
		}

		return done(command === 'stop' ? SPOKEN.notListening : SPOKEN.listening);
	}

	/** A request with a voice key missing: heard words are let go, typed ones say what is needed. */
	private withoutKeys({ source, mode }: TurnContext): Outcome {
		if (mode.kind === 'early') {
			return SUPERSEDED;
		}

		return source === 'typed' || source === 'click'
			? refused('KEY_REFUSED', SPOKEN.needsKeys)
			: CAPTURED;
	}

	/** An early decision that is not safe to act on yet is held for the final words. */
	private keepsForLater(run: ChosenRun, turnId: string): boolean {
		const { candidate, confidence } = run;
		const verdict = verdictOf({
			candidate,
			kind: candidate.kind === 'action' ? this.session.kindOf(candidate.action.tool) : null,
			confidence,
		});

		log.info('early turn decided', { turnId, key: candidate.key, verdict, confidence });

		if (verdict === 'act_now') {
			return false;
		}

		this.kept = { turnId, decision: { ...run, steps: this.session.steps } };

		return true;
	}

	/**
	 * Words that go to a dictation, or were meant for one: no model reads them, so nothing said here can open or
	 * close a pane. Null when they are a request.
	 */
	private async dictate(turn: TurnContext): Promise<Outcome | null> {
		const { text, source, turnId } = turn;

		if (this.takesDictation(turn) || (this.isSpoken(source) && this.dictationTurns > 0)) {
			void this.releaseHeld({ keepsScreen: true });
			const taken = await this.inDictationOrder(turn);

			if (taken) {
				return taken;
			}
		}

		// The voice model's wording of dictated words is not the person's: it is dropped
		if (this.session.isDictating) {
			return CAPTURED;
		}

		// "Send" with nothing open is for a dictation that is not there: no question back, nothing runs
		if (this.isSpoken(source) && this.session.isStraySend(text)) {
			log.info('send with no dictation open', { turnId });

			return CAPTURED;
		}

		return null;
	}

	private async inDictationOrder(turn: TurnContext): Promise<Outcome | null> {
		const { text, source, turnId, pauses } = turn;

		this.dictationTurns += 1;

		const run = this.dictationQueue.then(() =>
			// Read again after the wait: the turn before may have opened the field, or sent it
			this.takesDictation(turn)
				? this.session.perform({
						type: 'dictate',
						text,
						turnId,
						source,
						open: !this.session.isDictating,
						pauses,
					})
				: null,
		);

		this.dictationQueue = run.catch(() => undefined);

		try {
			return await run;
		} finally {
			this.dictationTurns -= 1;
		}
	}

	/**
	 * The person's own words go to a dictation: one is open, or (voice on) they start with the start word of a
	 * dictated field on screen.
	 */
	private takesDictation({ source, text }: Pick<TurnContext, 'source' | 'text'>): boolean {
		return (
			isOwnWords(source) &&
			(this.session.isDictating || (this.isSpoken(source) && this.session.opensDictation(text)))
		);
	}

	private isSpoken(source: TurnSource): boolean {
		return source === 'transcript' && !this.options.compose();
	}

	/** From here the turn is committed, unless a newer turn takes over while it waits in the session queue. */
	private async dispatch(
		run: ChosenRun,
		turn: TurnContext,
		isLatest: () => boolean,
	): Promise<Attempt> {
		const { candidate, args, call, dictated } = run;

		if (run.message) {
			const { target, text } = run.message;

			if (this.options.messageHoldMs && turn.source === 'transcript') {
				await this.hold.add({ target, text, turnId: turn.turnId });

				return attemptOf(DELIVERED, call);
			}

			return {
				outcome: await this.session.perform({
					type: 'message',
					action: target.action,
					paneId: target.paneId,
					text,
					turnId: turn.turnId,
				}),
				call,
				readsPanes: false,
			};
		}

		// Queued ahead of what this turn does
		void this.releaseHeld({ keepsScreen: true });

		return {
			outcome: await this.act({ candidate, args, dictated }, turn, isLatest),
			call,
			readsPanes: candidate.kind === 'meta' && candidate.meta === 'answer_from_screen',
		};
	}

	/**
	 * The rest of what is being said to a pane, and that pane: no model reads it, so half a sentence is never a
	 * request.
	 */
	private continuedTarget({ mode, source, isContinued }: TurnContext): DirectTarget | null {
		const { target } = this.hold;
		const isRest = isContinued === true && mode.kind === 'final' && source === 'transcript';

		return isRest && target?.paneId === this.session.messagePane?.paneId ? target : null;
	}

	private async sendHeld(
		{ target, text, turnId }: HeldMessage,
		{ keepsScreen }: { keepsScreen: boolean },
	): Promise<void> {
		const outcome = await this.session
			.perform({
				type: 'message',
				action: target.action,
				paneId: target.paneId,
				text,
				turnId,
				keepsScreen,
			})
			.catch((error: unknown) => {
				this.session.keepWords(target.action.args, text);

				return this.failureOf(error, turnId);
			});

		// Newer words own the caption by now
		if (!this.isTurning) {
			this.session.emit({
				type: 'turn',
				turnId,
				phase: 'idle',
				heard: '',
				reply: '',
				via: 'transcript',
				call: '',
			});
		}

		if (outcome.status !== 'delivered') {
			this.options.onUnsent?.(text, outcome);
		}
	}

	private async act(
		{
			candidate,
			args,
			dictated,
		}: { candidate: Candidate; args: Args; dictated: string | undefined },
		turn: TurnContext,
		isLatest: () => boolean,
	): Promise<Outcome> {
		const command = commandOf(candidate, args, turn, dictated);

		if (command) {
			return this.session.perform(command, { supersededIf: () => !isLatest() });
		}

		return candidate.kind === 'meta' ? this.answer(candidate, turn) : this.debugNote(turn);
	}

	/** A question about the screen, small talk, or something the workspace cannot do. */
	private async answer(
		{ meta }: Extract<Candidate, { kind: 'meta' }>,
		{ text }: TurnContext,
	): Promise<Outcome> {
		const speech = this.options.compose()
			? await this.options.haiku.reply({
					request: text,
					screen: this.session.screen(),
					kind: meta,
					...(meta === 'answer_from_screen' ? { texts: this.session.paneTexts() } : {}),
				})
			: '';

		return meta === 'unsupported'
			? refused('UNSUPPORTED', speech || SPOKEN.unsupported)
			: done(speech);
	}

	private async debugNote({ text }: TurnContext): Promise<Outcome> {
		const { saveNote, haiku } = this.options;

		// Before the fill: no model call for a note that has nowhere to go
		if (!saveNote) {
			return refused('UNSUPPORTED', SPOKEN.unsupported);
		}

		const { note } = await haiku.fill({
			request: text,
			history: [],
			screen: null,
			label: 'Add a debug note',
			params: {
				note: { type: 'text', description: 'The note itself, without "add a debug note"' },
			},
			current: { note: '' },
		});

		saveNote(typeof note === 'string' && note ? note : text);
		this.session.toast('Debug note saved');

		return done(SPOKEN.noted);
	}
}
