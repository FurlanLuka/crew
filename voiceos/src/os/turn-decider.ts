// One request becomes one decision: candidates → Jev → decide → Haiku's fill. Runs nothing itself.
import { createLogger } from '../log.js';
import {
	type ActionSpec,
	type Args,
	dictatedParamOf,
	type TurnSource,
	unboundVerbatimOf,
} from '../shared/os-protocol.js';
import { evictOldest } from './bounded.js';
import { ownPiecesOf } from './own-words.js';
import type { HaikuClient } from './providers/haiku.js';
import { type JevAnswers, type JevClient, jevRequestOf } from './providers/jev.js';
import { askedFor, ownTextOf, unansweredOf } from './rules/asked-for.js';
import { type Candidate, candidatesOf } from './rules/candidates.js';
import {
	acceptedArgs,
	type ChoiceAnswer,
	copyOwnWords,
	decide,
	type Decision,
	isOwnWords,
	resetPageOnChange,
	shortLabel,
} from './rules/decide.js';
import { exactlySaid } from './rules/exact.js';
import {
	type DirectTarget,
	directPaneOf,
	directTargetOf,
	isDirectWords,
	isMessageOpener,
	isOnlySounds,
	isSendHere,
	isShortReply,
	plainOf,
} from './rules/direct.js';
import { activeFirst } from './rules/workspace-rules.js';
import { shortNameOf } from './short-name.js';
import { wordsOf } from './session/dictation.js';
import {
	askToSettle,
	AWAITS_WORDS,
	CAPTURED,
	done,
	type Outcome,
	refused,
	SPOKEN,
	SUPERSEDED,
} from './session/outcome.js';
import type { WorkspaceSession } from './session/session.js';

const log = createLogger('os');

/** Earlier requests Jev and Haiku see, to resolve "instead" or "her" */
const MAX_REQUESTS = 4;

/** Words enough that a weak match is more likely a message than a request: no "did you mean" for it */
const LONG_UTTERANCE_WORDS = 12;

const BARE_YES = new Set([
	'yes',
	'yeah',
	'yep',
	'yup',
	'sure',
	'correct',
	'exactly',
	'right',
	"that's right",
	'yes please',
	'yes that one',
	'yeah that one',
	'that one',
	'yes exactly',
	'yeah exactly',
]);

/** "Yes", "yeah, that one": an answer to "did you mean" and nothing else. Longer words go to Jev. */
export const isBareYes = (text: string): boolean =>
	BARE_YES.has(
		text
			.toLowerCase()
			.replace(/[^\p{L}\p{N}']+/gu, ' ')
			.trim(),
	);

const BARE_NO = new Set([
	'no',
	'nope',
	'nah',
	'no thanks',
	'no thank you',
	'cancel',
	'cancel that',
	'cancel it',
	'never mind',
	'nevermind',
	'forget it',
]);

/** A no and nothing else, to a question that was just asked. */
export const isBareNo = (text: string): boolean => BARE_NO.has(plainOf(text));

/** How long a question about a missing value, or a card that opened as one, waits for its answer */
const ANSWER_MS = 60_000;

/** An option a question named, kept with the request it was about */
interface Offer {
	key: string;
	label: string;
	text: string;
	source: TurnSource;
	/** Asked whether the words were for something else: a no sends them here */
	otherwise?: DirectTarget;
}

interface Asked {
	question: string;
	/** The question had one real option: "Did you mean: Close this pane?" */
	offer: Offer | null;
	/** The first of two options ("Did you mean: X, or Y?"): a bare yes means it */
	first: Offer | null;
}

/** A value an action asked for: the next words are it. */
interface Wanted {
	key: string;
	label: string;
	field: string;
	/** What the request settled so far */
	args: Args;
	/** The part of the answer already said, when more words came before it was read */
	heard?: string;
	/** Words could go to the session when it was asked: once they cannot, that session asks something itself */
	couldSpeak: boolean;
	/** What the latest news already asked by then: news since is what the words may answer */
	news: ActionSpec | null;
	/** The screen it was asked on: a step taken since means something else is going on */
	steps: number;
	at: number;
}

/** The view the last request opened: when it is a question, a bare yes or no right after answers it. */
interface Opened {
	tool: string;
	at: number;
}

interface HeldWords {
	key: string;
	words: string;
}

/** `early`: words still being heard, which the final ones decide again, so nothing standing is consumed and no question is left behind */
export type Basis = 'request' | 'early' | { forced: string };

export interface DecideRequest {
	text: string;
	source: TurnSource;
	turnId: string;
	isLatest: () => boolean;
	basis: Basis;
	/** A model's request made of typed words: none heard are coming that say it better */
	isTyped?: boolean;
	/** A model's request whose own words are still being heard */
	isAhead?: boolean;
}

export interface ChosenRun {
	candidate: Candidate;
	args: Args;
	/** What Jev picked and how sure it was, as the caption shows it; empty when Jev was not asked */
	call: string;
	/** Words said with a request that opens a dictation */
	dictated?: string;
	confidence: number;
	/** Words for a pane on screen instead of a request: sent whole, and never lost to newer ones */
	message?: { target: DirectTarget; text: string };
}

export type Decided =
	{ kind: 'outcome'; outcome: Outcome; call: string } | ({ kind: 'run' } & ChosenRun);

const isGoingBack = (candidate: Candidate): boolean =>
	candidate.kind === 'focus' || (candidate.kind === 'builtin' && candidate.builtin === 'back');

const outcomeOnly = (outcome: Outcome, call = ''): Decided => ({ kind: 'outcome', outcome, call });

interface TurnDeciderOptions {
	session: WorkspaceSession;
	jev: JevClient;
	haiku: HaikuClient;
	confMin: number;
	now: () => number;
}

type ActionCandidate = Extract<Candidate, { kind: 'action' }>;
type Chosen = Extract<Decision, { status: 'chosen' }>;

/** What a turn knows by the time Jev has answered. */
interface AnsweredTurn extends DecideRequest {
	action: ChoiceAnswer;
	jevMs: number;
	candidates: Candidate[];
	held: HeldWords | null;
	lastAsk: Asked | null;
	offer: Offer | null;
}

const callOf = (key: string, { action, jevMs }: Pick<AnsweredTurn, 'action' | 'jevMs'>): string =>
	`${key} ${action.confidence.toFixed(2)} · jev ${jevMs}ms`;

/** Jev gave no answer: what the words were is not known. The cause is the failure to tell the person. */
export class UndecidedError extends Error {
	constructor(cause: unknown) {
		super('undecided', { cause });
	}
}

export class TurnDecider {
	private readonly requests: string[] = [];
	/**
	 * The words of a request whose action then needed one more answer ("Which channel?"): the answer's turn
	 * copies these, not the answer. Gone after the next turn, whatever it was
	 */
	private heldWords: HeldWords | null = null;
	/** The question the last turn ended on, for the turn that may answer it. Gone after the next turn */
	private asked: Asked | null = null;
	private wanted: Wanted | null = null;
	private opened: Opened | null = null;

	constructor(private readonly options: TurnDeciderOptions) {}

	/** A question, an offer or held words stand: the next turn reads them, so no early turn may run first */
	get hasStandingAsk(): boolean {
		return (
			this.asked !== null ||
			this.heldWords !== null ||
			this.isFresh(this.wanted) ||
			this.cardReplyOf('yes') !== null
		);
	}

	private isFresh(standing: { at: number } | null): boolean {
		return standing !== null && this.options.now() - standing.at < ANSWER_MS;
	}

	/**
	 * What a bare yes or no runs on the card the last request opened as a question. Only while that card is the
	 * one in use and nothing asked since: any other yes is for someone else.
	 */
	private cardReplyOf(reply: 'yes' | 'no'): ActionCandidate | null {
		const { session } = this.options;
		const [pane] = activeFirst(session.state);

		if (
			!pane ||
			!this.isFresh(this.opened) ||
			pane.tool !== this.opened?.tool ||
			session.state.pending ||
			session.isNewsAsking
		) {
			return null;
		}

		const action = pane.result.actions.find((each) => each.reply === reply);

		return action
			? {
					kind: 'action',
					key: `${pane.id}.${action.id}`,
					label: action.label,
					action,
					paneId: pane.id,
					resultId: pane.resultId,
				}
			: null;
	}

	/** A request later turns may refer back to. */
	remember(text: string): void {
		this.requests.push(text);
		evictOldest(this.requests, MAX_REQUESTS);
	}

	async decide(request: DecideRequest): Promise<Decided> {
		const reply =
			request.source === 'model_request' || request.basis !== 'request'
				? null
				: this.replyToCard(request.text);

		if (reply) {
			this.opened = null;

			return { kind: 'run', candidate: reply, args: reply.action.args, call: '', confidence: 1 };
		}

		const decided = (await this.answerWanted(request)) ?? (await this.decideRequest(request));

		const opens =
			decided.kind === 'run' && decided.candidate.kind === 'action' && !decided.message
				? { tool: decided.candidate.action.tool, at: this.options.now() }
				: null;

		// An early turn may be the one that opens the card, but its words settle nothing else; a model's
		// wording never does
		if (request.source !== 'model_request' && (opens || request.basis !== 'early')) {
			this.opened = opens;
		}

		return decided;
	}

	private replyToCard(text: string): ActionCandidate | null {
		if (isBareYes(text)) {
			return this.cardReplyOf('yes');
		}

		return isBareNo(text) ? this.cardReplyOf('no') : null;
	}

	/** The words after "What should the task do?": they are the value it asked for. Null when nothing was asked. */
	private async answerWanted(request: DecideRequest): Promise<Decided | null> {
		const { session, haiku } = this.options;
		const { text, source, turnId, basis, isTyped, isLatest } = request;
		const { wanted } = this;

		if (!wanted || typeof basis === 'object') {
			return null;
		}

		const candidate = candidatesOf({
			state: session.state,
			roots: session.spokenRoots(),
			canUndo: false,
			source,
		}).find(
			(c): c is ActionCandidate =>
				c.kind === 'action' && c.key === wanted.key && c.label === wanted.label,
		);

		const isStale =
			!this.isFresh(wanted) ||
			wanted.steps !== session.steps ||
			session.state.pending !== null ||
			(session.isNewsAsking && session.askingNews !== wanted.news) ||
			(wanted.couldSpeak && !this.canSpeakToSession());

		// These words are for something else by now
		if (isStale || !candidate) {
			this.wanted = null;

			return null;
		}

		// The person's own words are the answer, never a guess at them or a model's wording
		if (basis === 'early' || (source === 'model_request' && !isTyped)) {
			return outcomeOnly(SUPERSEDED);
		}

		if (isOnlySounds(text)) {
			return outcomeOnly(CAPTURED);
		}

		if (isBareNo(text)) {
			this.wanted = null;
			log.info('asked value declined', { turnId, field: wanted.field });

			return outcomeOnly(done(SPOKEN.nothingChanged));
		}

		log.info('asked value given', { turnId, field: wanted.field });
		// The question stands while its answer is read: words said meanwhile are the rest of it
		const answer = [wanted.heard, text.trim()].filter(Boolean).join(' ');
		const held: Wanted = { ...wanted, heard: answer };

		this.wanted = held;
		const pieces = await ownPiecesOf({
			haiku,
			copied: { [wanted.field]: answer },
			action: candidate.action,
			turnId,
		});
		const args = await this.withNames(candidate.action, { ...wanted.args, ...pieces }, turnId);

		if (!isLatest()) {
			return outcomeOnly(SUPERSEDED);
		}

		if (this.wanted === held) {
			this.wanted = null;
		}

		return this.runOrAsk(candidate, args, { call: '', confidence: 1 });
	}

	/** The params that name another one's words, written once every other value is there. */
	private async withNames(action: ActionSpec, args: Args, turnId: string): Promise<Args> {
		if (unansweredOf(action, args)) {
			return args;
		}

		const named = { ...args };

		for (const [field, param] of Object.entries(action.params)) {
			const words = param.type === 'text' && param.names ? args[param.names] : null;

			if (typeof words === 'string' && args[field] === undefined) {
				named[field] = await shortNameOf({
					haiku: this.options.haiku,
					words,
					label: action.label,
					turnId,
				});
			}
		}

		return named;
	}

	private canSpeakToSession(): boolean {
		return directPaneOf(this.options.session.state) !== null;
	}

	/** Runs an action whose values are all there, or asks for the first one that is not. */
	private runOrAsk(
		candidate: ActionCandidate,
		args: Args,
		{ call, confidence }: Pick<ChosenRun, 'call' | 'confidence'>,
	): Decided {
		const missing = unansweredOf(candidate.action, args);

		if (!missing) {
			return { kind: 'run', candidate, args, call, confidence };
		}

		this.wanted = {
			field: missing.field,
			key: candidate.key,
			label: candidate.label,
			args,
			couldSpeak: this.canSpeakToSession(),
			news: this.options.session.askingNews,
			steps: this.options.session.steps,
			at: this.options.now(),
		};

		return outcomeOnly(askToSettle('MISSING_VALUE', missing.question), call);
	}

	private async decideRequest(request: DecideRequest): Promise<Decided> {
		const { session } = this.options;
		const { text, source, turnId, basis, isLatest } = request;
		const isEarly = basis === 'early';
		const forced = typeof basis === 'object' ? basis.forced : null;
		const base = {
			state: session.state,
			roots: session.spokenRoots(),
			canUndo: session.hasHistory,
			source,
		};
		const plain = candidatesOf(base);
		const lastAsk = this.asked;
		// Whom the words were said to: a screen that changes while Jev reads them does not redirect them
		const target = forced ? null : directTargetOf(plain, session.state);
		// The person's own words may still be coming, and it is theirs to answer
		const isTheirs = target !== null && source === 'model_request';

		// An early turn only reads what stands: the final words' turn is the one that answers it
		if (!isEarly && !isTheirs) {
			this.asked = null;
		}

		// An option only stands while the screen still has it, under the same words
		const standing = (option: Offer | null | undefined): Offer | null =>
			!forced && option && plain.some((c) => c.key === option.key && shortLabel(c) === option.label)
				? option
				: null;
		const offer = standing(lastAsk?.offer);

		if (isEarly && (offer || lastAsk?.offer?.otherwise)) {
			return outcomeOnly(SUPERSEDED);
		}

		// The answer itself: Jev scores a bare "Yes." under the threshold, and the person would be asked again
		const accepted = offer ?? standing(lastAsk?.first);

		if (accepted && source !== 'model_request' && isBareYes(text)) {
			return this.takeOffer(accepted, request);
		}

		const toHere = lastAsk?.offer;

		// Holds however long ago the news was: the words asked about must not go with it
		// Not while the "no" may be for a confirmation, or for news that came since
		if (
			toHere?.otherwise &&
			target &&
			source === 'transcript' &&
			isSendHere(text) &&
			(this.openingOfNews(plain)?.key ?? toHere.key) === toHere.key
		) {
			return {
				kind: 'run',
				candidate: toHere.otherwise,
				args: toHere.otherwise.action.args,
				call: '',
				confidence: 1,
				message: { target: toHere.otherwise, text: toHere.text },
			};
		}

		const exact = forced ? null : this.takeExact(plain, request);

		if (exact) {
			return exact;
		}

		const candidates = askedFor({
			candidates: offer ? candidatesOf({ ...base, offer: offer.label }) : plain,
			text,
			isReworded: source === 'model_request' && !request.isTyped,
			isTalking: target !== null,
			offered: [
				...(forced ? [forced] : []),
				...[lastAsk?.offer, lastAsk?.first, this.heldWords].flatMap((each) => each?.key ?? []),
			],
		});
		const jevStart = this.options.now();
		const answers = await this.askJev(
			text,
			candidates,
			forced ? null : (lastAsk?.question ?? null),
		).catch((error: unknown) => {
			throw new UndecidedError(error);
		});
		const jevMs = this.options.now() - jevStart;
		// The person already said which one: Jev's answer still resolves the record and the values
		const action =
			forced && answers.action && candidates.some((c) => c.key === forced)
				? { choice: forced, confidence: 1, probabilities: { [forced]: 1 } }
				: answers.action;

		const spokenTo =
			action && target
				? this.speakTo(target, {
						...request,
						action,
						jevMs,
						candidates,
						held: null,
						lastAsk,
						offer,
					})
				: null;

		// Before newer words count: a message is not replaced by the one after it
		if (spokenTo?.kind === 'run' && spokenTo.message) {
			return spokenTo;
		}

		if (!isLatest()) {
			return outcomeOnly(SUPERSEDED);
		}

		if (spokenTo) {
			return spokenTo;
		}

		if (isTheirs && this.asked === lastAsk) {
			this.asked = null;
		}

		if (!action) {
			return outcomeOnly(refused('JEV_FAILED', SPOKEN.notWorkedOut));
		}

		const { action: _action, entity, ...enums } = answers;
		const decision = decide({
			action,
			entity,
			enums,
			candidates,
			confMin: this.options.confMin,
		});

		log.info('jev answered', {
			turnId,
			choice: action.choice,
			confidence: action.confidence,
			jevMs,
			candidates: candidates.length,
		});

		const held = isEarly ? null : this.heldWords;

		if (!isEarly) {
			this.heldWords = null;
		}

		const turn: AnsweredTurn = {
			...request,
			action,
			jevMs,
			candidates,
			held,
			lastAsk,
			offer,
		};

		return decision.status === 'ask' ? this.ask(decision, turn) : this.choose(decision, turn);
	}

	/** An action's exact words: it runs at once, on the person's own final words only. Null when Jev decides. */
	private takeExact(
		candidates: Candidate[],
		{ text, source, turnId, basis, isTyped, isAhead }: DecideRequest,
	): Decided | null {
		const { session } = this.options;
		// A card already open is not gone to: the words are for it
		const exact = exactlySaid(
			candidates.filter((c) => c.kind === 'action' && !session.isShowing(c.action)),
			text,
		);

		if (!exact) {
			return null;
		}

		// The final words are on their way, and run it: nothing else may act on these first
		if (basis === 'early' || (source === 'model_request' && !isTyped && isAhead)) {
			return outcomeOnly(AWAITS_WORDS);
		}

		if (!isOwnWords(source)) {
			return null;
		}

		log.info('said exactly', { turnId, key: exact.key });
		this.heldWords = null;

		return {
			kind: 'run',
			candidate: exact,
			args: exact.action.args,
			call: exact.key,
			confidence: 1,
		};
	}

	/**
	 * Words for the pane on screen that takes them, instead of a request; null when they are a request. Only a
	 * message outlives newer words, so nothing standing changes for a turn they took over.
	 */
	private speakTo(target: DirectTarget, turn: AnsweredTurn): Decided | null {
		const { confMin } = this.options;
		const { text, source, turnId, basis, action, candidates, lastAsk, isLatest } = turn;
		const isLong = wordsOf(text).length >= LONG_UTTERANCE_WORDS;
		const isHeard = source === 'transcript';

		const isSurelyForPane = action.choice === target.key && action.confidence >= confMin;

		// Typed elsewhere and worded by the voice model: shown in the box, for the person to send
		if (source === 'model_request' && turn.isTyped && isSurelyForPane) {
			if (isLatest()) {
				this.asked = null;
				this.heldWords = null;
			}

			return {
				kind: 'run',
				candidate: target,
				args: target.action.args,
				call: callOf(target.key, turn),
				confidence: action.confidence,
				dictated: text,
			};
		}

		if (
			!(isHeard || (source === 'model_request' && !turn.isTyped)) ||
			!isDirectWords({ action, candidates, target, confMin, isLong })
		) {
			return null;
		}

		// The voice model's wording is never sent for the person: their own words get their try
		if (!isHeard) {
			return outcomeOnly(SUPERSEDED);
		}

		// A few words after a question are its answer, however unclear, unless they are surely for the pane
		if (lastAsk && !isLong && !isSurelyForPane) {
			return null;
		}

		const call = callOf(target.key, turn);
		const news = isShortReply(text) ? this.openingOfNews(candidates) : null;
		// Asked once about the same news: what follows is not asked about again
		const opening = lastAsk?.offer?.otherwise && lastAsk.offer.key === news?.key ? null : news;
		const run = {
			kind: 'run' as const,
			candidate: target,
			args: target.action.args,
			call,
			confidence: action.confidence,
		};

		if (!opening && !isOnlySounds(text) && !isMessageOpener(text)) {
			if (basis !== 'early') {
				this.heldWords = null;
			}

			return { ...run, message: { target, text } };
		}

		if (!isLatest() || (opening && basis === 'early')) {
			return outcomeOnly(SUPERSEDED, call);
		}

		if (!opening) {
			return isOnlySounds(text) ? outcomeOnly(CAPTURED, call) : { ...run, dictated: '' };
		}

		log.info('short reply after news from elsewhere: asked', { turnId });
		this.asked = {
			question: SPOKEN.replyElsewhere,
			offer: {
				key: opening.key,
				label: shortLabel(opening),
				text,
				source,
				otherwise: target,
			},
			first: null,
		};

		return outcomeOnly(askToSettle('AMBIGUOUS_ACTION', SPOKEN.replyElsewhere), call);
	}

	/** What opens the pane that just asked something, when it is not the one on screen. */
	private openingOfNews(candidates: Candidate[]): ActionCandidate | null {
		const news = this.options.session.askedElsewhere;

		return (
			candidates.find(
				(c): c is ActionCandidate => c.kind === 'action' && c.action.id === news?.id,
			) ?? null
		);
	}

	private askJev(text: string, candidates: Candidate[], asked: string | null): Promise<JevAnswers> {
		const { session, jev } = this.options;
		const { state, questions } = jevRequestOf({
			text,
			history: this.requests,
			screen: session.screen(),
			state: session.state,
			candidates,
			asked,
		});

		return jev.ask(state, questions);
	}

	/** The original request, decided again with the option the person said yes to as its answer. */
	private takeOffer(offer: Offer, { turnId, isLatest }: DecideRequest): Promise<Decided> {
		log.info('offer accepted', { turnId, key: offer.key });

		return this.decide({
			text: offer.text,
			source: offer.source,
			turnId,
			isLatest,
			basis: { forced: offer.key },
		});
	}

	private ask(decision: Extract<Decision, { status: 'ask' }>, turn: AnsweredTurn): Decided {
		const { text, source, turnId, basis, action, candidates, held, lastAsk, offer } = turn;
		const { question, reason, candidate: asked } = decision;
		const call = callOf(action.choice, turn);

		// Not asked from words that may still change: the final words decide again
		if (basis === 'early') {
			return outcomeOnly(SUPERSEDED, call);
		}

		const picked = candidates.find((c) => c.key === action.choice);

		// An unclear answer to "did you mean" (a mumble heard as a weak yes or no) gets the same question
		// again, with its offer still standing: the clear yes that follows takes it
		if (offer && lastAsk && picked?.kind === 'offer') {
			this.asked = lastAsk;

			return outcomeOnly(askToSettle(reason, lastAsk.question), call);
		}

		if (reason === 'AMBIGUOUS_ACTION' && wordsOf(text).length >= LONG_UTTERANCE_WORDS) {
			log.info('long words with no clear request', { turnId });

			return outcomeOnly(
				refused('UNSUPPORTED', SPOKEN.longMessage(this.options.session.dictationStartWord)),
				call,
			);
		}

		if (asked && isOwnWords(source) && unboundVerbatimOf(asked.action).length) {
			this.heldWords = { key: asked.key, words: held?.key === asked.key ? held.words : text };
		}

		const toOffer = (c: Candidate): Offer => ({
			key: c.key,
			label: shortLabel(c),
			text,
			source,
		});
		// Two options: Jev's pick is the first one named
		const first =
			!decision.offer && (picked?.kind === 'action' || picked?.kind === 'focus')
				? toOffer(picked)
				: null;

		this.asked = {
			question,
			offer: decision.offer ? toOffer(decision.offer) : null,
			first: first && question.includes(first.label) ? first : null,
		};

		return outcomeOnly(askToSettle(reason, question), call);
	}

	private async choose(decision: Chosen, turn: AnsweredTurn): Promise<Decided> {
		const { candidate } = decision;

		if (candidate.kind === 'offer') {
			const { otherwise } = turn.offer ?? {};

			if (candidate.answer === 'no' && turn.offer && otherwise) {
				return {
					kind: 'run',
					candidate: otherwise,
					args: otherwise.action.args,
					call: callOf(otherwise.key, turn),
					confidence: turn.action.confidence,
					message: { target: otherwise, text: turn.offer.text },
				};
			}

			return candidate.answer === 'no' || !turn.offer
				? outcomeOnly(done(SPOKEN.offerDeclined), callOf(turn.action.choice, turn))
				: this.takeOffer(turn.offer, turn);
		}

		const { source, isTyped, isAhead } = turn;

		// Going back twice is back where it was: only the person's final words do it, never a call ahead of them
		if (isGoingBack(candidate) && source === 'model_request' && !isTyped && isAhead) {
			return outcomeOnly(AWAITS_WORDS);
		}

		const run = {
			kind: 'run' as const,
			candidate,
			args: decision.args,
			call: callOf(candidate.key, turn),
			confidence: turn.action.confidence,
		};

		if (candidate.kind !== 'action') {
			return run;
		}

		const dictatedField = candidate.paneId ? dictatedParamOf(candidate.action) : null;

		if (dictatedField) {
			const dictated = await this.openingWords(dictatedField, candidate, turn);

			return turn.isLatest() ? { ...run, dictated } : outcomeOnly(SUPERSEDED);
		}

		const copied = await this.copyWords(decision, candidate, turn);

		if (!turn.isLatest()) {
			return outcomeOnly(SUPERSEDED);
		}

		const isAsking = Object.values(candidate.action.params).some(
			(each) => each.type === 'text' && each.question,
		);

		if (!copied && !isAsking) {
			return outcomeOnly(
				askToSettle('MISSING_VALUE', SPOKEN.ownWords),
				callOf(turn.action.choice, turn),
			);
		}

		const filled = await this.fill(
			decision,
			candidate.action,
			{ ...decision.args, ...copied },
			turn,
		);
		const args = await this.withNames(candidate.action, filled, turn.turnId);

		if (!turn.isLatest()) {
			return outcomeOnly(SUPERSEDED);
		}

		// Words that may still change ask nothing
		return turn.basis === 'early' && unansweredOf(candidate.action, args)
			? outcomeOnly(SUPERSEDED)
			: this.runOrAsk(candidate, args, run);
	}

	/**
	 * A dictated field opens instead of being filled from this one request. Words said along with the request
	 * ("tell her that the build is green") start it; a bare "write her a message" starts it empty.
	 */
	private async openingWords(
		field: string,
		candidate: ActionCandidate,
		{ text, source, held, turnId }: AnsweredTurn,
	): Promise<string> {
		if (!isOwnWords(source)) {
			return '';
		}

		const whole = (held?.key === candidate.key ? held.words : text).trim();
		const pieces = await ownPiecesOf({
			haiku: this.options.haiku,
			copied: { [field]: whole },
			action: candidate.action,
			turnId,
			isOpening: true,
		});
		const piece = pieces[field];

		return typeof piece === 'string' && piece !== whole ? piece : '';
	}

	/** The fields that take the person's own words; null when these words are not theirs to copy. */
	private async copyWords(
		{ copy }: Chosen,
		candidate: ActionCandidate,
		{ text, source, held, turnId }: AnsweredTurn,
	): Promise<Args | null> {
		if (!copy.length) {
			return {};
		}

		// Said earlier, before a question about this same action: those are the words, this turn was the answer
		const said = held?.key === candidate.key ? held.words : null;
		const own = copyOwnWords({
			copy,
			params: candidate.action.params,
			source: said === null ? source : 'typed',
			text: said ?? text,
		});

		if (own.status === 'ask') {
			log.info('own words needed', { turnId, fields: copy, source });

			return null;
		}

		const { action } = candidate;
		const pieces = await ownPiecesOf({
			haiku: this.options.haiku,
			copied: own.args,
			action,
			turnId,
			isOpening: Boolean(action.said),
		});

		return Object.fromEntries(
			Object.entries(pieces).map(([field, piece]) => [
				field,
				typeof piece === 'string' ? ownTextOf({ action, request: said ?? text, piece }) : piece,
			]),
		);
	}

	private async fill(
		{ fill }: Chosen,
		action: ActionSpec,
		args: Args,
		{ text, turnId }: AnsweredTurn,
	): Promise<Args> {
		const fields = Object.keys(fill);

		if (!fields.length) {
			return args;
		}

		const startedAt = this.options.now();
		const filled = await this.options.haiku.fill({
			request: text,
			history: this.requests,
			screen: this.options.session.screen(),
			label: action.label,
			params: fill,
			current: Object.fromEntries(fields.map((k) => [k, args[k] ?? null])),
		});
		// Like a click: only declared params, with values that fit them
		const kept = acceptedArgs(
			fill,
			Object.fromEntries(Object.entries(filled).filter(([, v]) => v !== '')),
		);

		log.info('haiku filled', {
			turnId,
			fields: Object.keys(kept),
			ms: this.options.now() - startedAt,
		});

		return resetPageOnChange(action.args, { ...args, ...kept });
	}
}
