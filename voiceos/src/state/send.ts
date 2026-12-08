import { isSdkAsk, type Input, type Stamped, type State } from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { answerInWords, resolveAsk } from './asks.js';
import { isAsideInFlight, startAside } from './aside.js';
import { cancelCommand, findCommandAsk, holdCommand, readGuardedCommand } from './commands.js';
import { buildSessionNote, deliverSend, joinNotes } from './delivery.js';
import { takeWaiting } from './attachments.js';
import { pushNotice, withoutEffects } from './helpers.js';
import { findRedirectAsk, releaseRedirect } from './redirect.js';
import type { QuestionAsk } from '../shared/questions.js';

type SendInput = Extract<Input, { type: 'send' }>;

export const describeWithdrawal = (ask: QuestionAsk, text: string): string => {
	// Answers already given are kept in the denial: asked again, the session need not ask them twice.
	const given = Object.entries(ask.answers ?? {}).map(
		([question, answer]) => `"${question}": "${answer}"`,
	);
	const denial = `The developer asked instead of choosing: "${text}". Answer in a <spoken> tag, then ask again.`;

	return given.length > 0 ? `${denial} Already answered, keep these: ${given.join('; ')}.` : denial;
};

interface WithdrawQuestionParams {
	state: State;
	ask: QuestionAsk;
	text: string;
	stamped: Stamped;
}

const withdrawQuestion = ({ state, ask, text }: WithdrawQuestionParams): ReducerResult =>
	// Asked about instead of answered: the session answers in its own turn and asks again, so the
	// developer sees the options again with the answer in mind (a plan or permission keeps waiting).
	resolveAsk(state, ask, { behavior: 'deny', message: describeWithdrawal(ask, text) });

export const reduceSend = (state: State, input: SendInput, stamped: Stamped): ReducerResult => {
	const session = state.sessions[input.ref];
	const text = input.text.trim();

	if (!session || !text) {
		return withoutEffects(state);
	}

	const focusedState = { ...state, focus: input.ref };
	const sdkAsk = state.asks.filter(isSdkAsk).find((ask) => ask.ref === input.ref);
	const command = readGuardedCommand(text);

	if (command) {
		// Held beside an open permission, a "yes" could approve the wrong one: that ask goes first.
		if (sdkAsk) {
			return withoutEffects(
				pushNotice({
					state: focusedState,
					ref: input.ref,
					text: `/${command} not sent: answer what it is waiting on first.`,
					stamped,
					suffix: 'refused',
				}),
			);
		}

		// One held yes/no per session: a waiting switch is kept (queued) before the command is held.
		const redirectAsk = findRedirectAsk(focusedState, input.ref);
		const released = redirectAsk
			? releaseRedirect({
					state: focusedState,
					ask: redirectAsk,
					stamped: { ...stamped, id: `${stamped.id}:kept` },
				})
			: { state: focusedState, effects: [] };
		const held = holdCommand({ state: released.state, ref: input.ref, command, text, stamped });

		return { state: held.state, effects: [...released.effects, ...held.effects] };
	}

	if (sdkAsk?.kind === 'question' && input.aside) {
		return withdrawQuestion({ state: focusedState, ask: sdkAsk, text, stamped });
	}

	// A question about what it waits on ("why step 3?") is answered aside: the plan keeps waiting.
	if (sdkAsk && input.aside) {
		return isAsideInFlight(session, text)
			? withoutEffects(focusedState)
			: startAside({
					state: focusedState,
					ref: input.ref,
					question: text,
					note: input.note?.trim() || undefined,
					stamped,
				});
	}

	if (sdkAsk) {
		return answerInWords({ state: focusedState, ask: sdkAsk, text, stamped });
	}

	// Anything else said while a command or a switch waits means the developer moved on from it:
	// the command is dropped, the switch kept for after the current work (it holds their words).
	const commandAsk = findCommandAsk(state, input.ref);
	const redirectAsk = findRedirectAsk(state, input.ref);
	const withoutCommand = commandAsk
		? cancelCommand({ state: focusedState, ask: commandAsk, stamped })
		: focusedState;
	const released = redirectAsk
		? releaseRedirect({
				state: withoutCommand,
				ask: redirectAsk,
				stamped: { ...stamped, id: `${stamped.id}:kept` },
			})
		: { state: withoutCommand, effects: [] };
	const current = released.state;

	// Words with files go as a message, never aside: the side fork has no tools to open them.
	const carried = takeWaiting(current, input.ref);

	// Checked again here: the session may have finished before the words were reduced.
	if (input.aside && session.status === 'running' && !carried.attachments) {
		return isAsideInFlight(session, text)
			? withoutEffects(current)
			: startAside({
					state: current,
					ref: input.ref,
					question: text,
					note: input.note?.trim() || undefined,
					stamped,
				});
	}

	const delivered = deliverSend({
		state: carried.state,
		ref: input.ref,
		text,
		note: joinNotes(input.note?.trim() || undefined, buildSessionNote(state, session)),
		attachments: carried.attachments,
		stamped,
	});

	return { state: delivered.state, effects: [...released.effects, ...delivered.effects] };
};
