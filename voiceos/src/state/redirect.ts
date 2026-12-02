import {
	type Attachment,
	COMMAND_TTL_MS,
	type Input,
	type PendingAsk,
	type Stamped,
	type State,
} from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { deliverSend, replaceRunning } from './delivery.js';
import { pushNotice, updateSession, withoutEffects } from './helpers.js';

export type RedirectAsk = Extract<PendingAsk, { kind: 'redirect' }>;

type RedirectInput = Extract<Input, { type: 'answer_redirect' }>;

export const findRedirectAsk = (state: State, ref: string): RedirectAsk | null => {
	const ask = state.asks.find((pending) => pending.ref === ref && pending.kind === 'redirect');

	return ask?.kind === 'redirect' ? ask : null;
};

interface OpenRedirectParams {
	state: State;
	ref: string;
	text: string;
	note: string | undefined;
	attachments: Attachment[] | undefined;
	stamped: Stamped;
}

export const openRedirect = ({
	state,
	ref,
	text,
	note,
	attachments,
	stamped,
}: OpenRedirectParams): ReducerResult => {
	// Stopping work the developer started is theirs to confirm: the page asks, and the words wait.
	const ask: RedirectAsk = {
		id: stamped.id,
		ref,
		at: stamped.at,
		kind: 'redirect',
		text,
		...(note ? { note } : {}),
		...(attachments?.length ? { attachments } : {}),
		target: state.sessions[ref]?.currentSendId ?? null,
	};

	return {
		state: { ...state, asks: [...state.asks, ask] },
		effects: [{ type: 'expire_command', askId: ask.id }],
	};
};

const removeAsk = (state: State, ask: RedirectAsk): State => ({
	...state,
	asks: state.asks.filter((pending) => pending.id !== ask.id),
});

interface ReleaseRedirectParams {
	state: State;
	ask: RedirectAsk;
	stamped: Stamped;
	// A stopped session keeps it for its next start instead of being started for it.
	shouldStart?: boolean;
}

export const releaseRedirect = ({
	state,
	ask,
	stamped,
	shouldStart = true,
}: ReleaseRedirectParams): ReducerResult => {
	// Not switching is never dropping: the instruction waits behind the current work.
	const delivered = deliverSend({
		state: removeAsk(state, ask),
		ref: ask.ref,
		text: ask.text,
		note: ask.note,
		attachments: ask.attachments,
		stamped,
		shouldStart,
	});

	return {
		state: pushNotice({
			state: delivered.state,
			ref: ask.ref,
			text: 'Not switched: it goes after the current work.',
			stamped,
			suffix: 'kept',
		}),
		effects: delivered.effects,
	};
};

interface QueueHeldRedirectParams {
	state: State;
	ask: RedirectAsk;
	at: number;
	// Ahead of everything waiting: the work it asked to stop has just ended.
	isFirst: boolean;
}

export const queueHeldRedirect = ({ state, ask, at, isFirst }: QueueHeldRedirectParams): State => {
	// Its words become a message as they are, with no question left open about them.
	const message = {
		id: ask.id,
		text: ask.text,
		at,
		...(ask.note ? { note: ask.note } : {}),
		...(ask.attachments ? { attachments: ask.attachments } : {}),
	};

	return updateSession(removeAsk(state, ask), ask.ref, (session) => ({
		...session,
		queue: isFirst ? [message, ...session.queue] : [...session.queue, message],
	}));
};

export const isRedirectInput = (input: Input): input is RedirectInput =>
	input.type === 'answer_redirect';

interface SwitchToParams {
	state: State;
	ask: RedirectAsk;
	text: string;
	stamped: Stamped;
}

const switchTo = ({ state, ask, text, stamped }: SwitchToParams): ReducerResult => {
	const withoutAsk = removeAsk(state, ask);
	const session = withoutAsk.sessions[ask.ref];

	// The turn it was asked about is still the one running (or none was recorded): it is stopped and
	// this goes instead. A different turn running means that one ended: this simply goes.
	if (
		session?.status === 'running' &&
		(ask.target === null || session.currentSendId === ask.target)
	) {
		return replaceRunning({
			state: withoutAsk,
			ref: ask.ref,
			text,
			note: ask.note,
			attachments: ask.attachments,
			stamped,
		});
	}

	return deliverSend({
		state: withoutAsk,
		ref: ask.ref,
		text,
		note: ask.note,
		attachments: ask.attachments,
		stamped,
	});
};

export const reduceRedirect = (
	state: State,
	input: RedirectInput | Extract<Input, { type: 'command_expired' }>,
	stamped: Stamped,
): ReducerResult => {
	const ask = state.asks.find((pending) => pending.id === input.askId);

	if (ask?.kind !== 'redirect') {
		return withoutEffects(state);
	}

	if (input.type === 'command_expired' || stamped.at - ask.at > COMMAND_TTL_MS) {
		return releaseRedirect({ state, ask, stamped });
	}

	const added = input.message?.trim();

	if (input.isApproved) {
		return switchTo({ state, ask, text: added ? `${ask.text} ${added}` : ask.text, stamped });
	}

	if (!added) {
		return releaseRedirect({ state, ask, stamped });
	}

	// "No, do X instead": X replaces the redirect, which is dropped.
	const dropped = pushNotice({
		state: removeAsk(state, ask),
		ref: ask.ref,
		text: 'Not switched; sent what was said instead.',
		stamped,
		suffix: 'dropped',
	});

	return deliverSend({
		state: dropped,
		ref: ask.ref,
		text: added,
		stamped,
	});
};
