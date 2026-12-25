import { createLogger } from '../log.js';
import type { Args, TurnSource } from '../shared/os-protocol.js';
import { type Clock, SYSTEM_CLOCK } from './clock.js';
import type { HaikuClient } from './providers/haiku.js';
import type { JevClient } from './providers/jev.js';
import { ProviderKeyError } from './providers/provider-key.js';
import type { Candidate } from './rules/candidates.js';
import { isOwnWords } from './rules/decide.js';
import { commandOf } from './session/command.js';
import {
	CAPTURED,
	codeOf,
	done,
	isTaken,
	isUnspoken,
	type Outcome,
	refused,
	SPOKEN,
	SUPERSEDED,
} from './session/outcome.js';
import type { WorkspaceSession } from './session/session.js';
import { type ChosenRun, TurnDecider } from './turn-decider.js';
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
	clock?: Clock;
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
 * now that the final words matched. A late one is for words newer ones overtook before they had a turn: only a
 * message is still worth running.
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
}

interface SayParams {
	text: string;
	source: TurnSource;
	/** The voice relay's own, so its caption and its tool call stay together */
	turnId?: string;
	pauses?: number[];
	/** Reserved when the words were heard; left out, the turn takes the next one */
	slot?: WordSlot | undefined;
}

interface Attempt {
	outcome: Outcome;
	call: string;
	readsPanes: boolean;
}

const attemptOf = (outcome: Outcome, call = ''): Attempt => ({ outcome, call, readsPanes: false });

const FINAL: TurnMode = { kind: 'final' };

/** Decided on words no turn of their own is running for: standing questions are left alone */
const isPassing = ({ kind }: TurnMode): boolean => kind === 'early' || kind === 'late';

/**
 * Turns a request into one workspace operation. Owns the turn state: which turn is the latest, how many are
 * in flight, and the order dictated words go in.
 */
export class Observer {
	private readonly session: WorkspaceSession;
	private readonly decider: TurnDecider;
	private readonly options: ObserverOptions;
	private readonly clock: Clock;
	/** The latest turn started; an older turn that has not dispatched yet is superseded */
	private turnSeq = 0;
	/** Turns between "heard" and "answered", Jev and Haiku included */
	private inFlight = 0;
	private kept: { turnId: string; decision: KeptDecision } | null = null;
	/** Utterances for a dictation run one at a time, in the order they were said, so the text keeps it */
	private dictationQueue: Promise<unknown> = Promise.resolve();
	/** Turns in that queue: words said right after a start word wait for it to open the field */
	private dictationTurns = 0;
	private readonly order = new WordOrder();

	constructor(options: ObserverOptions) {
		this.options = options;
		this.session = options.session;
		this.clock = options.clock ?? SYSTEM_CLOCK;
		this.decider = new TurnDecider({
			session: options.session,
			jev: options.jev,
			haiku: options.haiku,
			confMin: options.confMin,
			now: this.clock.now,
		});
	}

	/** A turn is between "heard" and "answered": announcements wait while one runs. */
	get isTurning(): boolean {
		return this.inFlight > 0;
	}

	get hasStandingAsk(): boolean {
		return this.decider.hasStandingAsk;
	}

	/** The next place in the order things were said, for words whose turn starts later. */
	reserveSlot(): WordSlot {
		return this.order.reserve();
	}

	/** One request, heard or typed. */
	say({ text, source, turnId, pauses = [], slot }: SayParams): Promise<TurnOutcome> {
		return this.start({
			text,
			source,
			turnId: turnId ?? this.session.newId('t'),
			pauses,
			mode: FINAL,
			slot: slot ?? (source === 'transcript' ? this.order.reserve() : null),
		});
	}

	/** Words newer ones overtook before their own turn began: sent if they are a message, else dropped. */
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
		// Late words never take over from the newer ones
		const myTurn = turn.mode.kind === 'late' ? -1 : ++this.turnSeq;

		this.inFlight += 1;

		try {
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
		const { outcome, call, readsPanes } = await this.attempt(turn, isLatest).catch(
			(error: unknown) => attemptOf(this.failureOf(error, turnId)),
		);

		// Dictated words are not a request either: later turns must not read them as one
		if (!isUnspoken(outcome)) {
			this.decider.remember(text);

			if (!isHeard) {
				this.caption(turn, { phase: 'speaking', reply: outcome.speech, call });
			}
		}

		if (isTaken(outcome)) {
			// The words are in the field or on their way now, and no reply is coming to end the caption that
			// showed them
			this.caption(turn, { phase: 'idle', heard: '', call });
		}

		log.info('turn finished', {
			turnId,
			status: outcome.status,
			code: codeOf(outcome),
			ms: this.clock.now() - startedAt,
		});

		return { ...outcome, turnId, call, readsPanes };
	}

	private failureOf(error: unknown, turnId: string): Outcome {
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
			if (mode.decision.isMessage || mode.decision.steps === this.session.steps) {
				return this.dispatch(mode.decision, turn, isLatest);
			}

			log.info('kept decision is stale: deciding again', { turnId });
		}

		const taken = await this.dictate(turn);

		if (taken) {
			return attemptOf(taken);
		}

		const decided = await this.decider.decide({
			text,
			source,
			turnId,
			isLatest,
			basis: isPassing(mode) ? 'early' : 'request',
		});

		if (decided.kind === 'outcome') {
			// Unsupported, refused or a failure: the final words decide again, and only they answer
			return attemptOf(isPassing(mode) ? SUPERSEDED : decided.outcome, decided.call);
		}

		const isOvertaken = !isLatest() && !decided.isMessage;

		if (isOvertaken || (mode.kind === 'early' && this.keepsForLater(decided, turnId))) {
			return attemptOf(SUPERSEDED, decided.call);
		}

		return this.dispatch(decided, turn, isLatest);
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

		// Where words are messages, what was said first goes first: a request said after one could take its
		// pane away. Never waited for inside the session's own queue, which the earlier turn needs
		if (turn.slot && this.session.messagePaneId) {
			await turn.slot.before;
		}

		if (run.isMessage && candidate.kind === 'action' && candidate.paneId) {
			const { action, paneId } = candidate;
			const { text, turnId } = turn;

			return {
				outcome: await this.session.perform({ type: 'message', action, paneId, text, turnId }),
				call,
				readsPanes: false,
			};
		}

		return {
			outcome: await this.act({ candidate, args, dictated }, turn, isLatest),
			call,
			readsPanes: candidate.kind === 'meta' && candidate.meta === 'answer_from_screen',
		};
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
