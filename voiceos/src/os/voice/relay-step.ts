// The voice relay's decisions, kept pure. Omnio sends the person's message, then usually calls the `workspace`
// tool; the observer starts on the message, and the tool call waits for that same turn. A message is fresh
// until a tool call consumes it, so one message never runs the observer twice.
//
// An early turn runs on words still being heard. When Omnio's final words are the same request, the early turn
// is that message's turn (or its kept decision runs as it); when they differ, the full request runs instead.
import { isSameRequest, isStartOfRequest } from './early-turn.js';

export interface EarlyTurn {
	turnId: string;
	text: string;
	/** `acted`: it ran, its outcome is the request's. `kept`: it decided, and waits for the final words */
	phase: 'running' | 'acted' | 'kept';
	/** A tool call that came before the words it is about: its turn is theirs, once they are the same */
	isCall?: true;
	/** Omnio was told what it did */
	isTold: boolean;
	/** The final words, waiting for this turn (it has the same request) to finish */
	claim: { turnId: string; text: string } | null;
	/**
	 * A newer request started after the claim: if this turn ends with nothing done, its request is not run
	 * again over the newer one
	 */
	isOvertaken: boolean;
}

export interface RelayState {
	fresh: string | null;
	/** The turn that last answered a tool call and the request it was asked with, until a new message arrives */
	answered: { turnId: string; request: string; isBeforeNews?: true } | null;
	/** The turn Omnio was told of by an event: a call for anything else, ahead of new words, is theirs */
	told?: { turnId: string; request: string } | undefined;
	/** The early turn of the utterance being heard */
	early?: EarlyTurn | undefined;
}

export const EMPTY_RELAY: RelayState = { fresh: null, answered: null };

/** `dropped`: nothing to act on or keep, so the final words decide on their own */
export type EarlyResult = 'acted' | 'kept' | 'dropped';

export type RelayEvent =
	/** `isDictated`: text for a field, which only the words themselves can fill */
	| { type: 'user_message'; text: string; turnId: string; isDictated: boolean }
	/** `isAhead`: words are being heard that Omnio has not finished */
	| {
			type: 'tool_call';
			callId: string;
			request: string;
			turnId: string;
			isAhead: boolean;
			/** What is being heard, when it is ahead */
			heard?: string;
	  }
	/** The person clicked: the next tool call is not a repeat of the last turn */
	| { type: 'event_sent' }
	/**
	 * News was announced: a message Omnio never called the tool for is spent, so the next call is not its turn.
	 * The repeat cache stays: a retry of a request held past its hold must never run it twice. The same words
	 * being said again are a new request: "go there" is about the latest news.
	 */
	| { type: 'announce_sent' }
	| { type: 'early_started'; turnId: string; text: string }
	| { type: 'early_finished'; turnId: string; result: EarlyResult }
	| { type: 'early_told'; turnId: string }
	/** Omnio was sent what a turn did, with no call asking */
	| { type: 'turn_told'; turnId: string; request: string };

export type RelayEffect =
	| {
			type: 'start_turn';
			turnId: string;
			text: string;
			source: 'transcript' | 'model_request';
			/** A call's own wording, the words it is about still being heard */
			isAhead?: true;
	  }
	| { type: 'answer_call'; callId: string; turnId: string }
	| { type: 'answer_cached'; callId: string; turnId: string }
	/** The final words wait for the early turn: their turn's outcome comes when it finishes */
	| { type: 'claim'; turnId: string }
	/** The call waiting for an early turn gets no outcome: a newer request took over */
	| { type: 'drop_claim'; turnId: string; earlyTurnId: string }
	/** The early turn acted: the claiming turn's outcome is its */
	| { type: 'resolve_with_early'; turnId: string; earlyTurnId: string }
	| { type: 'run_kept'; turnId: string; earlyTurnId: string; text: string }
	/**
	 * The final words are another request: the early turn's decision goes, and what it already did is replaced
	 * by this turn
	 */
	| {
			type: 'drop_early';
			earlyTurnId: string;
			turnId: string;
			text: string;
			hasActed: boolean;
			isTold: boolean;
	  };

export interface RelayStep {
	state: RelayState;
	effects: RelayEffect[];
}

/** The early turn, marked as overtaken by a newer request when its request was confirmed. */
const overtaken = (early: EarlyTurn | undefined): EarlyTurn | undefined =>
	early && { ...early, isOvertaken: early.isOvertaken || early.claim !== null };

/** The words of a call that ran ahead of them: its turn answers them too, unless it did nothing. */
const calledStep = (
	early: EarlyTurn,
	{ text, turnId }: Extract<RelayEvent, { type: 'user_message' }>,
): RelayStep => {
	// Asked again it is the same turn; a call for another request is its own
	const answered = { turnId: early.turnId, request: early.text };

	return early.phase === 'running'
		? {
				state: { fresh: null, answered, early: { ...early, claim: { turnId, text } } },
				effects: [{ type: 'claim', turnId }],
			}
		: { state: { fresh: null, answered }, effects: [] };
};

/** Omnio's final words. The same request as the early turn's: no new turn. Another: the full request runs. */
const messageStep = (
	{ early }: RelayState,
	message: Extract<RelayEvent, { type: 'user_message' }>,
): RelayStep => {
	const { text, turnId, isDictated } = message;
	const start: RelayEffect = { type: 'start_turn', turnId, text, source: 'transcript' };
	const heard: RelayState = { fresh: turnId, answered: null };

	if (!early) {
		return { state: heard, effects: [start] };
	}

	if (early.isCall && !early.claim) {
		return !isDictated && isSameRequest(early.text, text)
			? calledStep(early, message)
			: { state: heard, effects: [start] };
	}

	// Already confirmed by the final words: a newer request is its own turn, and the confirmed one still
	// settles its waiting call
	if (early.claim) {
		return { state: { ...heard, early: overtaken(early) }, effects: [start] };
	}

	if (!isSameRequest(early.text, text)) {
		return {
			state: heard,
			effects: [
				{
					type: 'drop_early',
					earlyTurnId: early.turnId,
					turnId,
					text,
					hasActed: early.phase === 'acted',
					isTold: early.isTold,
				},
				start,
			],
		};
	}

	switch (early.phase) {
		case 'acted':
			return {
				state: {
					fresh: early.turnId,
					answered: null,
					...(early.isTold ? { told: { turnId: early.turnId, request: early.text } } : {}),
				},
				effects: [],
			};
		case 'kept':
			return {
				state: heard,
				effects: [{ type: 'run_kept', turnId, earlyTurnId: early.turnId, text }],
			};
		case 'running':
			return {
				state: { ...heard, early: { ...early, claim: { turnId, text } } },
				effects: [{ type: 'claim', turnId }],
			};
	}
};

const toolCallStep = (
	state: RelayState,
	{ callId, request, turnId, isAhead, heard = '' }: Extract<RelayEvent, { type: 'tool_call' }>,
): RelayStep => {
	const { fresh, answered, told, early } = state;
	// Its own words being said again are a new request; a late call for it comes while others are
	const isTheirs =
		isAhead &&
		fresh !== null &&
		fresh === told?.turnId &&
		(!isSameRequest(told.request, request) || isStartOfRequest(heard, request));
	// Other words being said do not make a retry of what was asked before the news a new request
	const isSaidAgain =
		isAhead && answered?.isBeforeNews === true && isStartOfRequest(heard, request);

	if (fresh && !isTheirs) {
		return {
			// Final words waiting for an early turn still wait for it
			state: { ...state, fresh: null, answered: { turnId: fresh, request } },
			effects: [{ type: 'answer_call', callId, turnId: fresh }],
		};
	}

	// The same request again (a retry after a hold) must not repeat "create user" or "disable"
	if (
		answered &&
		!isSaidAgain &&
		(answered.request === request || isSameRequest(answered.request, request))
	) {
		return { state, effects: [{ type: 'answer_cached', callId, turnId: answered.turnId }] };
	}

	// A different request in the same response ("…and then open Chen") is its own turn. A call that comes ahead
	// of Omnio's final words also lands here: it runs the request, so an early turn not yet confirmed by them is
	// let go, and the call's turn takes its place: those words cannot run it a second time
	const isUnconfirmed = early !== undefined && early.claim === null;
	const called: EarlyTurn = {
		turnId,
		text: request,
		phase: 'running',
		isCall: true,
		isTold: false,
		claim: null,
		isOvertaken: false,
	};

	return {
		state: {
			fresh: null,
			answered: { turnId, request },
			early: isUnconfirmed || !early ? (isAhead ? called : undefined) : overtaken(early),
		},
		effects: [
			...(isUnconfirmed && !early.isCall
				? [
						{
							type: 'drop_early' as const,
							earlyTurnId: early.turnId,
							turnId,
							text: request,
							hasActed: false,
							isTold: false,
						},
					]
				: []),
			{
				type: 'start_turn',
				turnId,
				text: request,
				source: 'model_request',
				...(isAhead ? { isAhead: true as const } : {}),
			},
			{ type: 'answer_call', callId, turnId },
		],
	};
};

/** What final words already waiting for an early turn get when it ends. */
const claimEffectOf = (
	{ turnId: earlyTurnId, isOvertaken }: EarlyTurn,
	{ turnId, text }: { turnId: string; text: string },
	result: EarlyResult,
): RelayEffect => {
	if (result === 'acted') {
		return { type: 'resolve_with_early', turnId, earlyTurnId };
	}

	if (isOvertaken) {
		return { type: 'drop_claim', turnId, earlyTurnId };
	}

	return result === 'kept'
		? { type: 'run_kept', turnId, earlyTurnId, text }
		: { type: 'start_turn', turnId, text, source: 'transcript' };
};

const earlyFinishedStep = (
	state: RelayState,
	{ turnId, result }: Extract<RelayEvent, { type: 'early_finished' }>,
): RelayStep => {
	const { early } = state;

	if (early?.turnId !== turnId) {
		return { state, effects: [] };
	}

	if (early.claim) {
		// The call did nothing: its words run on their own, and what is asked next is about them
		const isRetried = early.isCall === true && result !== 'acted' && !early.isOvertaken;

		return {
			state: {
				...state,
				early: undefined,
				...(isRetried ? { fresh: early.claim.turnId, answered: null } : {}),
			},
			effects: [claimEffectOf(early, early.claim, result)],
		};
	}

	return {
		state: {
			...state,
			early: result === 'dropped' ? undefined : { ...early, phase: result },
		},
		effects: [],
	};
};

export const relayStep = (state: RelayState, event: RelayEvent): RelayStep => {
	switch (event.type) {
		case 'user_message':
			return messageStep(state, event);
		case 'tool_call':
			return toolCallStep(state, event);
		case 'event_sent':
			return { state: EMPTY_RELAY, effects: [] };
		case 'announce_sent':
			return {
				state: {
					...state,
					fresh: null,
					answered: state.answered && { ...state.answered, isBeforeNews: true },
				},
				effects: [],
			};
		case 'early_started':
			return {
				state: {
					...state,
					early: {
						turnId: event.turnId,
						text: event.text,
						phase: 'running',
						isTold: false,
						claim: null,
						isOvertaken: false,
					},
				},
				effects: [],
			};
		case 'early_finished':
			return earlyFinishedStep(state, event);
		case 'turn_told':
			return {
				state: { ...state, told: { turnId: event.turnId, request: event.request } },
				effects: [],
			};
		case 'early_told':
			return {
				state:
					state.early?.turnId === event.turnId
						? { ...state, early: { ...state.early, isTold: true } }
						: state,
				effects: [],
			};
	}
};
