import {
	isPeerAsk,
	isSdkAsk,
	type AllowOnce,
	type Denial,
	type Input,
	type PendingAsk,
	type PermissionDecision,
	type Session,
	type SdkAsk,
	type Stamped,
	type State,
} from '../shared/protocol.js';
import { buildRetryText } from '../shared/approval.js';
import { findOpenQuestion } from '../shared/questions.js';
import type { AskResult, Effect, ReducerResult } from './reducer.js';
import { cancelCommand, findCommandAsk } from './commands.js';
import { decideDelivery } from './delivery.js';
import { pushStreamItem, sendNow, updateSession, withoutEffects } from './helpers.js';
import { findRedirectAsk, releaseRedirect } from './redirect.js';
import { modeAfterPlanApproval, storeMode, withoutModeChanges } from './session-modes.js';
import { readMode, toSdkMode } from '../shared/modes.js';

const ASK_INPUTS = [
	'answer_permission',
	'answer_question',
	'decline_question',
	'answer_plan',
	'ask_opened',
	'ask_closed',
	'denied',
	'allow_denied',
	'dismiss_denial',
] as const;

type AskInput = Extract<Input, { type: (typeof ASK_INPUTS)[number] }>;

const ASK_INPUT_SET = new Set<string>(ASK_INPUTS);

const DENIALS_KEPT = 20;
const QUESTION_DECLINED = 'The developer declined to answer this question.';

const BUTTON_ASKS = new Set<PendingAsk['kind']>(['permission', 'question', 'plan', 'command']);

/**
 * The session waits on buttons: a permission, plan, question, held /clear or /compact. Typed words
 * never answer one: a "yes" meant for the session must not approve it. A call auto mode blocked is
 * not one: its card has its own Allow, and the session takes words meanwhile.
 */
export const isAwaitingButtons = (state: State, ref: string): boolean =>
	state.asks.some((ask) => ask.ref === ref && BUTTON_ASKS.has(ask.kind));

/**
 * Typed words that wait in the box while the session waits on its buttons. A "by the way" to a
 * working or blocked session still goes: it is answered aside, and the ask keeps waiting.
 */
export const holdsTypedWords = (state: State, ref: string, text: string): boolean =>
	isAwaitingButtons(state, ref) &&
	decideDelivery({ status: state.sessions[ref]?.status ?? 'stopped', utterance: text }) !== 'aside';

export const isAskInput = (input: Input): input is AskInput => ASK_INPUT_SET.has(input.type);

export const closeAsk = (state: State, askId: string): State => {
	const ask = state.asks.find((pendingAsk) => pendingAsk.id === askId);

	if (!ask) {
		return state;
	}

	const asks = state.asks.filter((pendingAsk) => pendingAsk.id !== askId);
	const settled = { ...state, asks };
	// A held command never blocks the turn: only the SDK's own asks do.
	const isStillBlocked = asks.some(
		(pendingAsk) => pendingAsk.ref === ask.ref && isSdkAsk(pendingAsk),
	);

	return updateSession(settled, ask.ref, (session) =>
		session.status === 'blocked' && !isStillBlocked ? { ...session, status: 'running' } : session,
	);
};

export const settleAsksForSession = (state: State, ref: string, message: string): ReducerResult => {
	// Stopping or interrupting a session denies all its asks at once; only the reducer settles them.
	// A held command has no SDK side to answer: it only closes.
	const effects: Effect[] = state.asks
		.filter((ask) => ask.ref === ref && isSdkAsk(ask))
		.map((ask) => ({
			type: 'resolve_ask',
			ref: ask.ref,
			askId: ask.id,
			result: { behavior: 'deny', message },
		}));

	// Another session's request docked here waits for the developer, whatever this session does.
	return {
		state: { ...state, asks: state.asks.filter((ask) => ask.ref !== ref || isPeerAsk(ask)) },
		effects,
	};
};

export const buildPermissionResult = (
	ask: SdkAsk,
	decision: PermissionDecision,
	message?: string,
): AskResult => {
	if (decision === 'deny') {
		return { behavior: 'deny', message: message?.trim() || 'The user declined this.' };
	}

	const remembered =
		decision === 'always' && ask.kind === 'permission' ? withoutModeChanges(ask.suggestions) : [];

	return {
		behavior: 'allow',
		updatedInput: ask.input,
		...(remembered.length > 0 ? { updatedPermissions: remembered } : {}),
	};
};

export const resolveAsk = (state: State, ask: PendingAsk, result: AskResult): ReducerResult => ({
	state: closeAsk(state, ask.id),
	effects: [{ type: 'resolve_ask', ref: ask.ref, askId: ask.id, result }],
});

const findAsk = <Kind extends PendingAsk['kind']>(
	state: State,
	askId: string,
	kind: Kind,
): Extract<PendingAsk, { kind: Kind }> | null => {
	const ask = state.asks.find((pendingAsk) => pendingAsk.id === askId);

	return ask?.kind === kind ? (ask as Extract<PendingAsk, { kind: Kind }>) : null;
};

export const isAllowedOnce = (
	allowOnce: AllowOnce | null,
	ask: PendingAsk,
): ask is Extract<PendingAsk, { kind: 'permission' }> =>
	allowOnce !== null &&
	ask.kind === 'permission' &&
	ask.toolName === allowOnce.toolName &&
	ask.summary === allowOnce.summary;

export const restoreModeEffects = (state: State, session: Session | undefined): Effect[] =>
	// The session's own mode is back as soon as the allowance is used or given up: one call, not the
	// whole turn.
	session?.allowOnce
		? [{ type: 'worker_set_mode', ref: session.ref, mode: toSdkMode(readMode(state, session.ref)) }]
		: [];

export const endAllowOnce = (state: State, ref: string): ReducerResult => {
	const effects = restoreModeEffects(state, state.sessions[ref]);

	return effects.length > 0
		? {
				state: updateSession(state, ref, (session) => ({ ...session, allowOnce: null })),
				effects,
			}
		: withoutEffects(state);
};

const allowDenied = (state: State, denialId: string, stamped: Stamped): ReducerResult => {
	const denial = state.denials.find((entry) => entry.id === denialId);
	const session = denial ? state.sessions[denial.ref] : undefined;

	if (!denial || !session) {
		return withoutEffects(state);
	}

	const retryText = buildRetryText(denial.summary);
	// Default mode routes the retried call to the server, which approves it without asking.
	const setModeEffect: Effect = { type: 'worker_set_mode', ref: denial.ref, mode: 'default' };
	const cleared = updateSession(
		{ ...state, denials: state.denials.filter((entry) => entry.id !== denial.id) },
		denial.ref,
		(deniedSession) => ({
			...deniedSession,
			allowOnce: {
				toolName: denial.toolName,
				summary: denial.summary,
				earlierAskIds: state.asks.filter((ask) => ask.ref === denial.ref).map((ask) => ask.id),
			},
		}),
	);

	if (session.status === 'idle') {
		const sent = sendNow({
			state: cleared,
			ref: denial.ref,
			text: retryText,
			itemId: stamped.id,
			at: stamped.at,
			isApproval: true,
		});

		return { state: sent.state, effects: [setModeEffect, ...sent.effects] };
	}

	// Pushed into the running turn, which takes it at once: queued, it would run after the turn ends
	// in auto mode again, and be blocked again.
	if (session.status === 'running' || session.status === 'blocked') {
		return {
			state: updateSession(cleared, denial.ref, (runningSession) =>
				pushStreamItem(runningSession, {
					id: stamped.id,
					at: stamped.at,
					kind: 'user',
					text: retryText,
					isApproval: true,
				}),
			),
			effects: [
				setModeEffect,
				{ type: 'worker_send', ref: denial.ref, text: retryText, isInfo: true },
			],
		};
	}

	const queued = updateSession(cleared, denial.ref, (deniedSession) => ({
		...deniedSession,
		queue: [
			...deniedSession.queue,
			{ id: stamped.id, text: retryText, at: stamped.at, isRetry: true as const },
		],
	}));

	return { state: queued, effects: [setModeEffect] };
};

interface AnswerInWordsParams {
	state: State;
	ask: SdkAsk;
	text: string;
	stamped: Stamped;
}

export const answerInWords = ({
	state,
	ask,
	text,
	stamped,
}: AnswerInWordsParams): ReducerResult => {
	// The turn is blocked on the ask, so words queued behind it would never be read: they answer it.
	switch (ask.kind) {
		case 'question': {
			const open = findOpenQuestion(ask);

			return reduceAsk(
				state,
				{
					type: 'answer_question',
					askId: ask.id,
					answers: open ? { [open.question.question]: text } : {},
				},
				stamped,
			);
		}

		case 'plan':
			return reduceAsk(
				state,
				{ type: 'answer_plan', askId: ask.id, isApproved: false, message: text },
				stamped,
			);
		case 'permission':
			return reduceAsk(
				state,
				{ type: 'answer_permission', askId: ask.id, decision: 'deny', message: text },
				stamped,
			);
	}
};

export const reduceAsk = (state: State, input: AskInput, stamped: Stamped): ReducerResult => {
	switch (input.type) {
		case 'answer_permission': {
			const ask = findAsk(state, input.askId, 'permission');

			if (!ask) {
				return withoutEffects(state);
			}

			const answered = resolveAsk(
				state,
				ask,
				buildPermissionResult(ask, input.decision, input.message),
			);
			// Another call asked while an allowance waited: once answered, auto mode is back. One that was
			// already open when it was given is not that call, and leaves it waiting.
			const isEarlier = state.sessions[ask.ref]?.allowOnce?.earlierAskIds.includes(ask.id) === true;
			const ended = isEarlier
				? withoutEffects(answered.state)
				: endAllowOnce(answered.state, ask.ref);

			return { state: ended.state, effects: [...answered.effects, ...ended.effects] };
		}

		case 'answer_question': {
			const ask = findAsk(state, input.askId, 'question');

			if (!ask) {
				return withoutEffects(state);
			}

			// Only answers to this ask's own questions count: nothing is filed under a question it lacks.
			const asked = new Set(ask.questions.map((entry) => entry.question));
			const answers = {
				...ask.answers,
				...Object.fromEntries(
					Object.entries(input.answers).filter(([question]) => asked.has(question)),
				),
			};
			const answered = { ...ask, answers };

			if (!findOpenQuestion(answered)) {
				return resolveAsk(state, ask, {
					behavior: 'allow',
					updatedInput: { ...ask.input, answers },
				});
			}

			const next = {
				...state,
				asks: state.asks.map((pendingAsk) => (pendingAsk.id === ask.id ? answered : pendingAsk)),
			};

			return withoutEffects(next);
		}

		case 'decline_question': {
			const ask = findAsk(state, input.askId, 'question');

			return ask
				? resolveAsk(state, ask, { behavior: 'deny', message: QUESTION_DECLINED })
				: withoutEffects(state);
		}

		case 'answer_plan': {
			const ask = findAsk(state, input.askId, 'plan');

			if (!ask) {
				return withoutEffects(state);
			}

			if (!input.isApproved) {
				return resolveAsk(state, ask, {
					behavior: 'deny',
					message: input.message?.trim() || 'The user wants changes to the plan before you start.',
				});
			}

			// The mode rides on the allow itself: a separate switch could lose to the CLI's own
			// leaving of plan mode.
			const after = modeAfterPlanApproval(state, ask.ref);
			const stored = storeMode({ state, ref: ask.ref, mode: after });

			return resolveAsk(stored, ask, {
				behavior: 'allow',
				updatedInput: ask.input,
				updatedPermissions: [{ type: 'setMode', mode: toSdkMode(after), destination: 'session' }],
			});
		}

		case 'ask_opened': {
			const { ask } = input;

			if (!state.sessions[ask.ref] || state.asks.some((pendingAsk) => pendingAsk.id === ask.id)) {
				return withoutEffects(state);
			}

			// The call the developer allowed, retried: approved at once, never asked.
			if (isAllowedOnce(state.sessions[ask.ref]?.allowOnce ?? null, ask)) {
				const ended = endAllowOnce(state, ask.ref);

				return {
					state: ended.state,
					effects: [
						{
							type: 'resolve_ask',
							ref: ask.ref,
							askId: ask.id,
							result: buildPermissionResult(ask, 'allow'),
						},
						...ended.effects,
					],
				};
			}

			// A "yes" typed next would be meant for this ask: a /clear still held must not take it, and a
			// held switch goes after the current work rather than wait behind it.
			const heldCommand = findCommandAsk(state, ask.ref);
			const heldRedirect = findRedirectAsk(state, ask.ref);
			const withoutCommand = heldCommand
				? cancelCommand({ state, ask: heldCommand, stamped })
				: state;
			const released = heldRedirect
				? releaseRedirect({
						state: withoutCommand,
						ask: heldRedirect,
						stamped: { ...stamped, id: `${stamped.id}:kept` },
					})
				: { state: withoutCommand, effects: [] };
			const cleared = released.state;
			const next = updateSession(
				{ ...cleared, asks: [...cleared.asks, ask] },
				ask.ref,
				(session) => ({
					...session,
					status: 'blocked',
				}),
			);

			return { state: next, effects: released.effects };
		}

		case 'ask_closed':
			return withoutEffects(closeAsk(state, input.askId));

		case 'denied': {
			const denial: Denial = {
				id: stamped.id,
				ref: input.ref,
				toolName: input.toolName,
				summary: input.summary,
				at: stamped.at,
			};

			return withoutEffects({
				...state,
				denials: [...state.denials, denial].slice(-DENIALS_KEPT),
			});
		}

		case 'allow_denied':
			return allowDenied(state, input.denialId, stamped);
		case 'dismiss_denial':
			return withoutEffects({
				...state,
				denials: state.denials.filter((denial) => denial.id !== input.denialId),
			});
	}
};
