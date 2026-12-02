// One session asking another, requesting a secret from it, or opening a task for a workstream. The
// main's reducer decides it all — which session the name means, the limits, the asker's card and the
// asked session's row — and the target's machine does only what it is told: run a read-only copy,
// copy a secret, or run crew task add.
import { listActiveInOrder, listVoiceRefsOn } from '../shared/active.js';
import { readSessionLabel } from '../shared/machines.js';
import {
	baseRef,
	isSetupRef,
	isTaskRef,
	machineOf,
	readMachine,
	toLocalRef,
} from '../shared/machine-ref.js';
import { nameFromMachine } from '../shared/tasks.js';
import type {
	Attachment,
	Input,
	PeerAsk,
	PeerRequest,
	PeerRequestKind,
	PeerRequestStatus,
	PeerRun,
	Session,
	Stamped,
	State,
	StreamItem,
} from '../shared/protocol.js';
import { findRefsByName } from '../router/refs.js';
import { deliverSend } from './delivery.js';
import { pushStreamItem, sayRef, updateSession, withoutEffects } from './helpers.js';
import type { Effect, ReducerResult } from './reducer.js';
import { patchPeerRun, settlePeerRun, settleRunsOf, startPeerRun } from './peer-runs.js';

// A few per turn: a session that keeps asking is stuck, and every ask costs a model call.
export const PEER_REQUESTS_PER_TURN = 3;
// The asker's tool call gives up at 190 s; the main settles anything still open a little later.
export const PEER_REQUEST_TTL_MS = 200_000;
// Waiting on the developer's Allow: long enough to come back to the desk.
export const PEER_ASK_TTL_MS = 15 * 60_000;
const LISTED_SESSIONS = 12;
// The developer's Allow for a request is its own ask, keyed beside the request.
const PEER_ASK_SUFFIX = ':ok';

type AskCard = Extract<StreamItem, { kind: 'session_ask' }>;

export type CardPatch = Partial<
	Pick<AskCard, 'status' | 'answer' | 'files' | 'read' | 'settledAt'>
>;

export const cardId = (requestId: string): string => `peer:${requestId}:asker`;

// The asking session's card for a request, patched from wherever its fate is decided.
export const patchCard = (
	state: State,
	ref: string,
	requestId: string,
	patch: CardPatch,
): State => {
	const session = state.sessions[ref];

	if (!session) {
		return state;
	}

	const id = cardId(requestId);
	const stream = session.stream.map((item) =>
		item.id === id && item.kind === 'session_ask' ? { ...item, ...patch } : item,
	);

	return { ...state, sessions: { ...state.sessions, [ref]: { ...session, stream } } };
};

// What Voice OS says when another session's secret request waits on the developer's Allow.
// names: the two sessions as they are said aloud ("store front, main"), else their labels.
export const describePeerAskAloud = (
	ask: PeerAsk,
	names: { from: string; to: string } = { from: ask.fromLabel, to: ask.toLabel },
): string => `${names.from} wants a copy of ${names.to}'s ${ask.what}. Allow?`;

// What Voice OS itself tells a session (a secret's path), so it is never read as the developer's.
const VOICE_OS_NOTE =
	'(Voice OS note: this message is from Voice OS, not the developer. It answers your request_secret call.)';

export type AskTarget = { kind: 'one'; ref: string } | { kind: 'refused'; reason: string };

const listCandidates = (state: State, refs: string[]): string =>
	refs.map((ref) => `${readSessionLabel(state, ref)} (${ref})`).join('; ');

const findExactRef = (state: State, written: string, refs: string[]): string | null => {
	const trimmed = written.trim();

	return refs.find((ref) => ref === trimmed || readSessionLabel(state, ref) === trimmed) ?? null;
};

// The name as the asking Claude wrote it: the session on the asker's own machine first, as the
// developer means the machine they are looking at.
export const resolveAskTarget = (state: State, from: string, written: string): AskTarget => {
	const reachable = listActiveInOrder(state).filter((ref) => !isSetupRef(ref));
	const exact = findExactRef(state, written, reachable);
	const named = exact ? [exact] : findRefsByName(state, written, reachable);
	const onSameMachine = named.filter((ref) => readMachine(ref) === readMachine(from));
	const matches = onSameMachine.length > 0 ? onSameMachine : named;
	const others = reachable.filter((ref) => ref !== from).slice(0, LISTED_SESSIONS);

	if (matches.length === 0) {
		return {
			kind: 'refused',
			reason: `No active session is called "${written}". Active sessions: ${listCandidates(state, others) || 'none besides you'}. Call again with one of these, or ask the developer.`,
		};
	}

	if (matches.length > 1) {
		return {
			kind: 'refused',
			reason: `"${written}" matches several sessions: ${listCandidates(state, matches)}. Call again with the full name in brackets, or ask the developer which one.`,
		};
	}

	const [ref] = matches as [string];

	return ref === from
		? { kind: 'refused', reason: 'That is you: ask another session.' }
		: { kind: 'one', ref };
};

export const checkPeerLimits = (session: Session): string | null =>
	session.peerRequestsInTurn >= PEER_REQUESTS_PER_TURN
		? `You already made ${PEER_REQUESTS_PER_TURN} requests to other sessions this turn. Go on with what you have, or ask the developer.`
		: null;

// ask_main: the asker's own workstream's main session — never itself.
const resolveOwnMain = (state: State, from: string): AskTarget => {
	const main = baseRef(from);

	if (main === from) {
		return {
			kind: 'refused',
			reason: 'You are the main session of this workstream: ask another session.',
		};
	}

	return state.sessions[main]
		? { kind: 'one', ref: main }
		: { kind: 'refused', reason: 'Your workstream has no main session here.' };
};

// open_task's workstream: the asker's own when none is named, else the one the name means, on the
// asker's machine first. Any workstream, active or not: a task waits there until it is started.
export const resolveTaskTarget = (state: State, from: string, written: string): AskTarget => {
	if (!written.trim()) {
		return { kind: 'one', ref: baseRef(from) };
	}

	const workstreams = listVoiceRefsOn(state, null);
	const exact = findExactRef(state, written, workstreams);
	const named = exact ? [exact] : findRefsByName(state, written, workstreams);
	const onSameMachine = named.filter((ref) => readMachine(ref) === readMachine(from));
	const matches = onSameMachine.length > 0 ? onSameMachine : named;

	if (matches.length === 1) {
		return { kind: 'one', ref: matches[0] as string };
	}

	return {
		kind: 'refused',
		reason:
			matches.length === 0
				? `No workstream is called "${written}". Workstreams: ${listCandidates(state, workstreams.slice(0, LISTED_SESSIONS)) || 'none'}. Call again with one of these, or leave it out for your own.`
				: `"${written}" matches several workstreams: ${listCandidates(state, matches)}. Call again with the full name in brackets.`,
	};
};

// Who a task reports to, as the task's machine names it: the asker (a task or another
// workstream's main session); none when a workstream's own main session opens it.
const reportsTo = (from: string, target: string): string | undefined =>
	!isTaskRef(from) && baseRef(from) === target
		? undefined
		: nameFromMachine(from, machineOf(target));

interface PushCardParams {
	state: State;
	ref: string;
	id: string;
	request: PeerRequestKind;
	peer: string;
	peerRef?: string;
	text: string;
	status: PeerRequestStatus;
	answer?: string;
	files?: Attachment[];
	at: number;
}

const pushCard = ({ state, ref, id, at, files, answer, peerRef, ...card }: PushCardParams): State =>
	updateSession(state, ref, (session) =>
		pushStreamItem(session, {
			id: cardId(id),
			at,
			kind: 'session_ask',
			requestId: id,
			...card,
			...(peerRef ? { peerRef } : {}),
			...(answer ? { answer } : {}),
			...(files?.length ? { files } : {}),
		}),
	);

interface SettleParams {
	state: State;
	// The asker, the asked session, and the request between them.
	from: string;
	to: string;
	id: string;
	card: CardPatch;
	run: Pick<PeerRun, 'status'> & Partial<Pick<PeerRun, 'answer'>>;
	at: number;
}

// Every way a request ends: its card on the asking session and its row on the asked one, together.
const settleRequest = ({ state, from, to, id, card, run, at }: SettleParams): State =>
	settlePeerRun(patchCard(state, from, id, { ...card, settledAt: at }), to, id, run, at);

const answerAsker = (ref: string, id: string, text: string, files: Attachment[] = []): Effect => ({
	type: 'session_ask_answered',
	ref,
	id,
	text,
	files,
});

const countRequest = (state: State, ref: string): State =>
	updateSession(state, ref, (session) => ({
		...session,
		peerRequestsInTurn: session.peerRequestsInTurn + 1,
	}));

const withRequest = (state: State, request: PeerRequest): State => ({
	...state,
	peerRequests: [...state.peerRequests, request],
});

const withoutRequest = (state: State, id: string): State => ({
	...state,
	peerRequests: state.peerRequests.filter((request) => request.id !== id),
});

type Requested = Extract<Input, { type: 'session_ask_requested' }>;

const refuse = (state: State, input: Requested, reason: string, at: number): ReducerResult => ({
	state: pushCard({
		state,
		ref: input.ref,
		id: input.id,
		request: input.kind,
		peer: input.session,
		text: input.text,
		status: 'refused',
		answer: reason,
		at,
	}),
	effects: [answerAsker(input.ref, input.id, reason)],
});

interface OpenPeerAskParams {
	state: State;
	ask: PeerAsk;
}

const openPeerAsk = ({ state, ask }: OpenPeerAskParams): ReducerResult => ({
	state: { ...state, asks: [...state.asks, ask] },
	effects: [
		// Said wherever the developer is: it waits on them, and lapses if nobody answers.
		{
			type: 'speak',
			text: describePeerAskAloud(ask, { from: sayRef(state, ask.ref), to: sayRef(state, ask.to) }),
			source: 'alert',
			ref: ask.ref,
			isAsking: true,
		},
		{ type: 'expire_peer', key: ask.id, ms: PEER_ASK_TTL_MS },
	],
});

export const reduceSessionAskRequested = (
	state: State,
	input: Requested,
	stamped: Stamped,
): ReducerResult => {
	const asker = state.sessions[input.ref];

	if (!asker) {
		return withoutEffects(state);
	}

	const target =
		input.kind === 'task'
			? resolveTaskTarget(state, input.ref, input.session)
			: input.toMain
				? resolveOwnMain(state, input.ref)
				: resolveAskTarget(state, input.ref, input.session);

	if (target.kind === 'refused') {
		return refuse(state, input, target.reason, stamped.at);
	}

	const to = target.ref;
	const limit = checkPeerLimits(asker);

	if (limit) {
		return refuse(state, input, limit, stamped.at);
	}

	const fromLabel = readSessionLabel(state, input.ref);
	const toLabel = readSessionLabel(state, to);
	const counted = countRequest(state, input.ref);
	const card = {
		ref: input.ref,
		id: input.id,
		request: input.kind,
		peer: toLabel,
		peerRef: to,
		text: input.text,
		at: stamped.at,
		...(input.files.length ? { files: input.files } : {}),
	};

	if (input.kind === 'task') {
		const from = reportsTo(input.ref, to);

		return {
			state: pushCard({ state: counted, status: 'asking', ...card }),
			effects: [
				{
					type: 'crew_task',
					id: input.id,
					ref: to,
					command: {
						type: 'task_add',
						ref: toLocalRef(to),
						title: input.text,
						...(input.body?.trim() ? { body: input.body } : {}),
						...(from ? { from } : {}),
					},
					next: { kind: 'answer', ref: input.ref, id: input.id },
				},
			],
		};
	}

	const run = { requestId: input.id, fromRef: input.ref, fromLabel, text: input.text };

	if (input.kind === 'secret') {
		const opened = openPeerAsk({
			state: startPeerRun(
				pushCard({ state: counted, status: 'waiting_ok', ...card }),
				to,
				{ ...run, kind: 'secret', status: 'waiting_ok' },
				stamped.at,
			),
			ask: {
				id: `${input.id}${PEER_ASK_SUFFIX}`,
				ref: input.ref,
				at: stamped.at,
				kind: 'secret',
				to,
				fromLabel,
				toLabel,
				what: input.text,
				requestId: input.id,
			},
		});

		return {
			state: withRequest(opened.state, {
				id: input.id,
				kind: 'secret',
				from: input.ref,
				to,
				at: stamped.at,
			}),
			effects: [
				...opened.effects,
				answerAsker(
					input.ref,
					input.id,
					`Asked the developer to allow copying ${input.text} from ${toLabel}. If they do, a message tells you the path of a private temp file holding it.`,
				),
			],
		};
	}

	const asking = startPeerRun(
		pushCard({ state: counted, status: 'asking', ...card }),
		to,
		{ ...run, kind: 'ask', status: 'asking' },
		stamped.at,
	);

	return {
		state: withRequest(asking, { id: input.id, kind: 'ask', from: input.ref, to, at: stamped.at }),
		effects: [
			{ type: 'session_fork', ref: to, id: input.id, fromLabel, question: input.text },
			{ type: 'expire_peer', key: input.id, ms: PEER_REQUEST_TTL_MS },
		],
	};
};

const describeFiles = (files: Attachment[]): string =>
	files.length ? ` (${files.length} file${files.length === 1 ? '' : 's'} attached)` : '';

type Settled = Extract<Input, { type: 'session_fork_settled' }>;

export const reduceSessionForkSettled = (
	state: State,
	input: Settled,
	stamped: Stamped,
): ReducerResult => {
	const request = state.peerRequests.find((pending) => pending.id === input.id);

	// Already settled (it timed out, or the link resent it): nothing waits for this any more.
	if (!request) {
		return withoutEffects(state);
	}

	const settled = withoutRequest(state, request.id);
	const toLabel = readSessionLabel(state, request.to);
	const ends = { from: request.from, to: request.to, id: request.id, at: stamped.at };

	if (input.status === 'answered') {
		return {
			state: settleRequest({
				state: settled,
				...ends,
				card: {
					status: 'answered',
					answer: input.answer,
					...(input.files.length ? { files: input.files } : {}),
					...(input.read.length ? { read: input.read } : {}),
				},
				run: { status: 'answered', answer: input.answer },
			}),
			effects: [
				answerAsker(
					request.from,
					request.id,
					`${toLabel} answered${describeFiles(input.files)}:\n\n${input.answer}`,
					input.files,
				),
			],
		};
	}

	// Answering would need work run there: that is a task now, never an Allow.
	if (input.status === 'needs_work') {
		return {
			state: settleRequest({
				state: settled,
				...ends,
				card: { status: 'failed', answer: input.answer },
				run: { status: 'failed', answer: input.answer },
			}),
			effects: [
				answerAsker(
					request.from,
					request.id,
					`${toLabel} would have to run something to answer: ${input.answer}. To have it done, open a task for that workstream (open_task) or tell the developer.`,
				),
			],
		};
	}

	return {
		state: settleRequest({
			state: settled,
			...ends,
			card: { status: 'failed', answer: input.answer },
			run: { status: 'failed', answer: input.answer },
		}),
		effects: [answerAsker(request.from, request.id, `No answer from ${toLabel}: ${input.answer}.`)],
	};
};

// No answer in time (a remote that dropped and never came back): the asker hears that, once. A
// secret that never came is told as a copy that failed, as the asker was promised a message.
export const reducePeerRequestExpired = (
	state: State,
	key: string,
	stamped: Stamped,
): ReducerResult => {
	const request = state.peerRequests.find((pending) => pending.id === key);

	if (!request) {
		return reducePeerAskLapsed(state, key, stamped.at);
	}

	if (request.kind === 'secret') {
		return reduceSecretTransferred(
			state,
			{
				type: 'secret_transferred',
				ref: request.from,
				id: key,
				path: null,
				reason: 'no answer in time',
			},
			stamped,
		);
	}

	const toLabel = readSessionLabel(state, request.to);

	return {
		state: settleRequest({
			state: withoutRequest(state, key),
			from: request.from,
			to: request.to,
			id: request.id,
			at: stamped.at,
			card: { status: 'failed', answer: 'no answer in time' },
			run: { status: 'failed', answer: 'no answer in time' },
		}),
		effects: [answerAsker(request.from, request.id, `No answer from ${toLabel} in time.`)],
	};
};

const withoutAsk = (state: State, askId: string): State => ({
	...state,
	asks: state.asks.filter((pending) => pending.id !== askId),
});

const findPeerAsk = (state: State, askId: string): PeerAsk | undefined =>
	state.asks.find((ask): ask is PeerAsk => ask.id === askId && ask.kind === 'secret');

const closePeerAsk = (state: State, ask: PeerAsk, answer: string, at: number): State =>
	settleRequest({
		state: withoutRequest(withoutAsk(state, ask.id), ask.requestId),
		from: ask.ref,
		to: ask.to,
		id: ask.requestId,
		at,
		card: { status: 'refused', answer },
		run: { status: 'refused', answer },
	});

// The developer's Allow ran out of time. Its request goes too, even when the ask itself went first
// (its machine removed), so nothing waits on it forever.
const reducePeerAskLapsed = (state: State, askId: string, at: number): ReducerResult => {
	const ask = findPeerAsk(state, askId);

	if (ask) {
		return withoutEffects(closePeerAsk(state, ask, 'nobody allowed it in time', at));
	}

	const requestId = askId.endsWith(PEER_ASK_SUFFIX)
		? askId.slice(0, -PEER_ASK_SUFFIX.length)
		: null;
	const request = state.peerRequests.find((pending) => pending.id === requestId);

	return request
		? withoutEffects(
				settleRequest({
					state: withoutRequest(state, request.id),
					from: request.from,
					to: request.to,
					id: request.id,
					at,
					card: { status: 'refused', answer: 'nobody allowed it in time' },
					run: { status: 'refused', answer: 'nobody allowed it in time' },
				}),
			)
		: withoutEffects(
				requestId
					? settleRunsOf(
							state,
							requestId,
							{ status: 'refused', answer: 'nobody allowed it in time' },
							at,
						)
					: state,
			);
};

export const reduceAnswerPeer = (
	state: State,
	input: Extract<Input, { type: 'answer_peer' }>,
	stamped: Stamped,
): ReducerResult => {
	const ask = findPeerAsk(state, input.askId);

	if (!ask) {
		return withoutEffects(state);
	}

	if (!input.isApproved) {
		return withoutEffects(closePeerAsk(state, ask, 'the developer said no', stamped.at));
	}

	// Copying now: the card and the row both read as under way until the copy lands.
	const copying = patchPeerRun(
		patchCard(withoutAsk(state, ask.id), ask.ref, ask.requestId, { status: 'asking' }),
		ask.to,
		ask.requestId,
		{ status: 'asking' },
	);

	return {
		state: copying,
		effects: [
			{ type: 'secret_transfer', ref: ask.to, id: ask.requestId, what: ask.what, toRef: ask.ref },
			{ type: 'expire_peer', key: ask.requestId, ms: PEER_REQUEST_TTL_MS },
		],
	};
};

// The secret's result reaches the asker as a message from Voice OS: the asked session never said it.

export const reduceSecretTransferred = (
	state: State,
	input: Extract<Input, { type: 'secret_transferred' }>,
	stamped: Stamped,
): ReducerResult => {
	const request = state.peerRequests.find((pending) => pending.id === input.id);

	if (!request) {
		return withoutEffects(state);
	}

	const toLabel = readSessionLabel(state, request.to);
	const reason = input.reason ?? 'unknown reason';
	const text = input.path
		? `The developer allowed a copy of ${toLabel}'s secret. It is in ${input.path} (readable only by you). Copy or source it from there; never print, echo or read its contents into this conversation.`
		: `The secret from ${toLabel} could not be copied: ${reason}.`;
	// The card keeps the file's path (never its contents); the asked side only that it went.
	const settled = settleRequest({
		state: withoutRequest(state, request.id),
		from: request.from,
		to: request.to,
		id: request.id,
		at: stamped.at,
		card: input.path
			? { status: 'answered', answer: input.path }
			: { status: 'failed', answer: reason },
		run: input.path ? { status: 'answered' } : { status: 'failed', answer: reason },
	});

	return deliverSend({
		state: settled,
		ref: request.from,
		text,
		note: VOICE_OS_NOTE,
		info: 'Voice OS',
		isSpoken: false,
		stamped,
	});
};
