import { createLogger } from '../../log.js';
import type { Clock } from '../clock.js';
import type { Observer, TurnOutcome } from '../observer.js';
import { isUnspoken, type Outcome } from '../session/outcome.js';
import type { WorkspaceSession } from '../session/session.js';
import { earlyBlockerOf, endsLikeASentence, isSameRequest, SETTLE_MS } from './early-turn.js';
import type { EarlyResult, RelayEffect, RelayEvent, RelayState } from './relay-step.js';
import type { RelayTurns } from './relay-turns.js';
import type { LineToken } from './voice-line.js';

const log = createLogger('os');

/** What the relay knows and does for an early turn. */
interface EarlyHost {
	session: WorkspaceSession;
	observer: Observer;
	turns: RelayTurns;
	clock: Clock;
	/** The line and the words as they are now; a wait is over once either moved */
	moment: () => Moment;
	/** The words Omnio already finished hearing */
	finishedWords: () => string;
	isMuted: () => boolean;
	relay: () => RelayState;
	apply: (event: RelayEvent) => void;
	tellDone: (request: string, outcome: Outcome) => void;
}

export interface Moment {
	line: LineToken | null;
	revision: number;
}

const isSameMoment = (a: Moment, b: Moment): boolean =>
	a.line !== null && a.line === b.line && a.revision === b.revision;

/** Runs the workspace on the words being heard once they settle, and squares that with the final words. */
export class EarlyTurns {
	/** The words being heard as Omnio writes them, punctuation kept */
	private settling = '';
	private hasTried = false;
	/** The step count around the early turn: a replaced guess folds into the full turn */
	private steps = { before: 0, after: 0 };
	/** The full request that replaced a guess Omnio was told about: Omnio hears its outcome too */
	private followUp: string | null = null;
	/** The full request that replaced a guess that acted: its undo step takes the guess's */
	private fold: string | null = null;

	constructor(private readonly host: EarlyHost) {}

	/** The words being heard changed: an early turn may run on them once they hold still. */
	arm(heard: string): void {
		const moment = this.host.moment();

		this.settling = heard;

		if (moment.line) {
			this.host.clock.after(SETTLE_MS, () => void this.tryRun(moment));
		}
	}

	/** The utterance is over; the next one may run early again. */
	finishUtterance(): void {
		this.hasTried = false;
	}

	/** A tool call carries this turn's outcome to Omnio: no event for it as well. */
	answeredByCall(turnId: string): void {
		if (this.followUp === turnId) {
			this.followUp = null;
		}
	}

	/** The final words are another request: the guess's decision goes, and this turn replaces what it did. */
	replaced({
		turnId,
		earlyTurnId,
		hasActed,
		isTold,
	}: Extract<RelayEffect, { type: 'drop_early' }>): void {
		this.host.observer.takeKept(earlyTurnId);
		log.info('early turn replaced', { turnId, earlyTurnId, hasActed });

		if (hasActed) {
			this.fold = turnId;
		}

		if (isTold) {
			this.followUp = turnId;
		}
	}

	/**
	 * A full request ended. When it replaced a guess: one undo step for both, and Omnio hears its outcome if it
	 * believed the guess and no tool call asked.
	 */
	afterTurn(turnId: string, text: string, outcome: Outcome): void {
		if (this.fold === turnId) {
			this.fold = null;
			this.host.session.foldEarlyStep(this.steps);
		}

		if (this.followUp === turnId) {
			this.followUp = null;

			if (!isUnspoken(outcome)) {
				this.host.tellDone(text, outcome);
				this.host.apply({ type: 'turn_told', turnId, request: text });
			}
		}
	}

	/** The next line starts clean. A pending undo fold stays: it is about the workspace's history, not the line. */
	reset(): void {
		this.hasTried = false;
		this.followUp = null;
	}

	private async tryRun(moment: Moment): Promise<void> {
		const { host } = this;
		const { session, observer, turns } = host;

		if (!isSameMoment(moment, host.moment())) {
			return;
		}

		const text = this.settling;
		const blocker = earlyBlockerOf({
			not_settled: !endsLikeASentence(text),
			already_tried: this.hasTried || host.relay().early?.isCall === true,
			finished_words: isSameRequest(text, host.finishedWords()),
			dictating: session.isDictating,
			opens_dictation: session.opensDictation(text),
			pending: session.state.pending !== null,
			ask_standing: observer.hasStandingAsk,
			turn_in_flight: observer.isTurning || turns.isRunning,
			muted: host.isMuted(),
		});

		if (blocker) {
			log.debug('early turn not started', { reason: blocker });

			return;
		}

		const turnId = session.newId('t');

		this.hasTried = true;
		this.steps = { before: session.steps, after: session.steps };
		host.apply({ type: 'early_started', turnId, text });
		const turn = observer.sayEarly(text, turnId);

		turns.track(turnId, turn);
		this.finish({ turnId, text, outcome: await turn, moment });
	}

	/** It acted, kept its decision for the final words, or left them to decide alone. */
	private finish({
		turnId,
		text,
		outcome,
		moment,
	}: {
		turnId: string;
		text: string;
		outcome: TurnOutcome;
		moment: Moment;
	}): void {
		const { host } = this;
		const result = this.resultOf(turnId, outcome);

		this.steps.after = host.session.steps;

		if (result === 'acted') {
			host.turns.settle(turnId, outcome);
		} else {
			host.turns.forget(turnId);
		}

		log.info('early turn finished', { turnId, result });
		host.apply({ type: 'early_finished', turnId, result });
		const { early } = host.relay();
		const isUnclaimedAct =
			early?.turnId === turnId && early.phase === 'acted' && early.claim === null;

		// Words that moved on while it ran are not what it did: the final words decide, and nothing is said
		if (isUnclaimedAct && isSameMoment(moment, host.moment())) {
			host.tellDone(text, outcome);
			host.apply({ type: 'early_told', turnId });
		}
	}

	/** Only a view that loaded counts as done: a failure is left for the final words to try again. */
	private resultOf(turnId: string, { status }: Outcome): EarlyResult {
		if (status === 'done') {
			return 'acted';
		}

		return this.host.observer.hasKept(turnId) ? 'kept' : 'dropped';
	}
}
