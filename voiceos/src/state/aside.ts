import { readShownText } from '../shared/spoken-tags.js';
import type { Input, Session, Stamped, State, StreamItem } from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { deliverSend } from './delivery.js';
import { openRedirect } from './redirect.js';
import { normalizeSaid, pushStreamItem, updateSession, withoutEffects } from './helpers.js';

type AsideSettledInput = Extract<Input, { type: 'aside_settled' }>;

export const isAsideInFlight = (session: Session, question: string): boolean => {
	// The same question asked again while its answer is on the way is heard once.
	const asked = normalizeSaid(question);

	return session.stream.some(
		(item) =>
			item.kind === 'aside' && item.status === 'asking' && normalizeSaid(item.question) === asked,
	);
};

interface StartAsideParams {
	state: State;
	ref: string;
	question: string;
	note?: string | undefined;
	stamped: Stamped;
}

export const startAside = ({
	state,
	ref,
	question,
	note,
	stamped,
}: StartAsideParams): ReducerResult => {
	const item: StreamItem = {
		id: stamped.id,
		at: stamped.at,
		kind: 'aside',
		question,
		answer: null,
		status: 'asking',
		...(note ? { note } : {}),
	};

	return {
		state: updateSession(state, ref, (session) => pushStreamItem(session, item)),
		effects: [
			{ type: 'side_answer', ref, itemId: stamped.id, question, ...(note ? { note } : {}) },
		],
	};
};

export const isAsideInput = (input: Input): input is AsideSettledInput =>
	input.type === 'aside_settled';

export const reduceAside = (
	state: State,
	input: AsideSettledInput,
	stamped: Stamped,
): ReducerResult => {
	const { question } = input;

	if (!state.sessions[input.ref]) {
		return withoutEffects(state);
	}

	const asked = state.sessions[input.ref]?.stream.find((item) => item.id === input.itemId);
	const note = asked?.kind === 'aside' ? asked.note : undefined;
	const settled = updateSession(state, input.ref, (current) => ({
		...current,
		stream: current.stream.map((item) =>
			item.id === input.itemId && item.kind === 'aside'
				? { ...item, status: input.status, answer: input.answer && readShownText(input.answer) }
				: item,
		),
	}));

	// Answered: the page shows it beside the turn.
	if (input.status === 'answered' && input.answer) {
		return withoutEffects(settled);
	}

	// The question changes what the session is doing: that is the developer's call, asked like a redirect.
	if (input.isChangingWork && state.sessions[input.ref]?.status === 'running') {
		return openRedirect({
			state: settled,
			ref: input.ref,
			text: question,
			note,
			attachments: undefined,
			stamped,
		});
	}

	// Not answerable beside the work: it becomes work, queued like a typed message and never lost (its
	// turn may have ended while the fork thought: then it goes at once). deliverSend, not reduceSend: a
	// permission that opened meanwhile must not take it as its answer.
	return deliverSend({
		state: settled,
		ref: input.ref,
		text: question,
		note,
		stamped,
		shouldStart: false,
	});
};
