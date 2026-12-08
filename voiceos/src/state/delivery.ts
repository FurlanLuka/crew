import type {
	Attachment,
	DevServer,
	QueuedMessage,
	Session,
	SessionStatus,
	Stamped,
	State,
} from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { sendNow, startWorker, updateSession, withoutEffects } from './helpers.js';
import { joinAttachments } from './attachments.js';

export const joinNotes = (
	carried: string | undefined,
	added: string | undefined,
): string | undefined => {
	// Words merged into one message keep what each carried; the same note twice is read once.
	if (!carried || !added || carried.includes(added)) {
		return carried || added;
	}

	return `${carried}\n\n${added}`;
};

export const buildSituationNote = (servers: DevServer[]): string => {
	// Read by the session's Claude only; never shown as the developer's words.
	const downServers = servers.filter(
		(server) => server.state === 'died' || server.state === 'not listening',
	);

	if (downServers.length === 0) {
		return '';
	}

	const down = downServers
		.map((server) => `${server.name} ${server.state}${server.detail ? ` (${server.detail})` : ''}`)
		.join('; ');

	return `(Voice OS, not the developer — context for the message below: dev servers down: ${down}.)`;
};

/** A session's first message since it started carries what only Voice OS knows: its servers down. */
export const buildSessionNote = (state: State, session: Session): string | undefined => {
	const isFirstMessage =
		session.status === 'stopped' || (session.isFresh && session.queue.length === 0);

	if (!isFirstMessage) {
		return undefined;
	}

	return buildSituationNote(state.devServers[session.ref] ?? []) || undefined;
};

// Interrupting a turn stops every agent it started, so words for a session whose agents still run
// are folded into its turn instead: Claude Code reads them between tool rounds and the agents finish.
const hasRunningAgents = (session: Session | undefined): boolean =>
	(session?.subagents.length ?? 0) > 0;

interface FoldIntoTurnParams {
	state: State;
	ref: string;
	text: string;
	note: string | undefined;
	attachments: Attachment[] | undefined;
	stamped: Stamped;
	// Voice OS's own information keeps its label.
	info?: string;
}

const foldIntoTurn = ({
	state,
	ref,
	text,
	note,
	attachments,
	stamped,
	info,
}: FoldIntoTurnParams): ReducerResult =>
	sendNow({
		state,
		ref,
		text,
		note,
		attachments,
		itemId: stamped.id,
		at: stamped.at,
		...(info ? { info } : {}),
	});

export interface DeliverSendParams {
	state: State;
	ref: string;
	text: string;
	note?: string;
	// The developer's attached files that go with these words.
	attachments?: Attachment[];
	stamped: Stamped;
	// A stopped session is started for it; false only queues it (a question set aside earlier).
	shouldStart?: boolean;
	// Voice OS's own information (a task's hand-over, a secret's path), labelled with where it is
	// from: never the developer's words.
	info?: string;
}

// Words that reach the session itself: sent now, or queued behind the running work.
export const deliverSend = ({
	state,
	ref,
	text,
	note,
	attachments,
	stamped,
	shouldStart = true,
	info,
}: DeliverSendParams): ReducerResult => {
	const labelled = info ? { info } : {};
	const session = state.sessions[ref];

	if (!session) {
		return withoutEffects(state);
	}

	if (session.status === 'idle') {
		return sendNow({
			state,
			ref,
			text,
			note,
			attachments,
			itemId: stamped.id,
			at: stamped.at,
			...labelled,
		});
	}

	const queuedMessage: QueuedMessage = {
		id: stamped.id,
		text,
		at: stamped.at,
		...(note ? { note } : {}),
		...(attachments?.length ? { attachments } : {}),
		...labelled,
	};
	const queued = updateSession(state, ref, (current) => ({
		...current,
		// Voice OS's own information answers nothing the developer was asked.
		needsUser: info ? current.needsUser : null,
		queue: [...current.queue, queuedMessage],
	}));

	return session.status === 'stopped' && shouldStart
		? startWorker(queued, ref)
		: withoutEffects(queued);
};

interface ReplaceRunningParams {
	state: State;
	ref: string;
	text: string;
	note: string | undefined;
	attachments: Attachment[] | undefined;
	stamped: Stamped;
	// Voice OS's own information moved to the front keeps its label.
	info?: string;
}

export const replaceRunning = ({
	state,
	ref,
	text,
	note,
	attachments,
	stamped,
	info,
}: ReplaceRunningParams): ReducerResult => {
	// The running turn's work is replaced, not added to: it is interrupted, and these words go first;
	// whatever else waits keeps its place behind them.
	const session = state.sessions[ref];

	if (!session) {
		return withoutEffects(state);
	}

	if (hasRunningAgents(session)) {
		return foldIntoTurn({
			state,
			ref,
			text,
			note,
			attachments,
			stamped,
			...(info ? { info } : {}),
		});
	}

	const message: QueuedMessage = {
		id: stamped.id,
		text,
		at: stamped.at,
		...(info ? { info } : {}),
		...(note ? { note } : {}),
		...(attachments?.length ? { attachments } : {}),
	};

	return {
		state: updateSession(state, ref, (current) => ({
			...current,
			// Voice OS's own information answers nothing the developer was asked.
			needsUser: info ? current.needsUser : null,
			queue: [message, ...current.queue],
		})),
		effects: [{ type: 'worker_interrupt', ref }],
	};
};

const ASIDE_PATTERN = /\b(?:by the way|btw)\b/i;

export interface DecideDeliveryParams {
	status: SessionStatus;
	utterance: string;
}

export type Delivery = 'send' | 'aside';

// A working session, or one waiting on a plan or permission, answers "by the way" aside: the work is
// not disturbed and the ask keeps waiting. Anything else is a message.
export const decideDelivery = ({ status, utterance }: DecideDeliveryParams): Delivery =>
	(status === 'running' || status === 'blocked') && ASIDE_PATTERN.test(utterance)
		? 'aside'
		: 'send';

interface SendFirstParams {
	state: State;
	ref: string;
	message: QueuedMessage;
	stamped: Stamped;
}

const sendFirst = ({ state, ref, message, stamped }: SendFirstParams): ReducerResult => {
	// Words wanted now replace the running work, as a switch the developer confirmed.
	const session = state.sessions[ref];

	if (!session) {
		return withoutEffects(state);
	}

	if (session.status === 'running') {
		return replaceRunning({
			state,
			ref,
			text: message.text,
			note: message.note,
			attachments: message.attachments,
			stamped: { ...stamped, id: message.id },
			...(message.info ? { info: message.info } : {}),
		});
	}

	const first = updateSession(state, ref, (current) => ({
		...current,
		queue: [message, ...current.queue],
	}));

	// "Now" on a stopped session starts it, as any words sent to it would.
	return session.status === 'stopped' ? startWorker(first, ref) : withoutEffects(first);
};

interface PromoteQueuedParams {
	state: State;
	ref: string;
	queuedId: string;
	stamped: Stamped;
}

export const promoteQueued = ({
	state,
	ref,
	queuedId,
	stamped,
}: PromoteQueuedParams): ReducerResult => {
	const message = state.sessions[ref]?.queue.find((queued) => queued.id === queuedId);

	if (!message) {
		return withoutEffects(state);
	}

	const rest = updateSession(state, ref, (current) => ({
		...current,
		queue: current.queue.filter((queued) => queued.id !== queuedId),
	}));

	return sendFirst({ state: rest, ref, message, stamped });
};

// Voice OS's retries and its own information are not the developer's: never merged into theirs,
// promoted with theirs or taken back as theirs.
export const isDevelopersMessage = (message: QueuedMessage): boolean =>
	!message.isRetry && !message.info;

interface PromoteAllQueuedParams {
	state: State;
	ref: string;
	stamped: Stamped;
}

export const promoteAllQueued = ({
	state,
	ref,
	stamped,
}: PromoteAllQueuedParams): ReducerResult => {
	// Send all now: the developer's queued messages become one, in the order they were said, so
	// Claude reads the request once. A retry Voice OS queued keeps its place: it was never theirs.
	const waiting = state.sessions[ref]?.queue.filter(isDevelopersMessage) ?? [];
	const [first] = waiting;

	if (!first) {
		return withoutEffects(state);
	}

	const note = waiting.map((message) => message.note).reduce(joinNotes, undefined);
	const attachments = waiting
		.map((message) => message.attachments)
		.reduce(joinAttachments, undefined);
	const merged: QueuedMessage = {
		id: first.id,
		text: waiting.map((message) => message.text).join('\n\n'),
		at: first.at,
		...(note ? { note } : {}),
		...(attachments ? { attachments } : {}),
	};
	const rest = updateSession(state, ref, (current) => ({
		...current,
		queue: current.queue.filter((message) => !isDevelopersMessage(message)),
	}));

	return sendFirst({ state: rest, ref, message: merged, stamped });
};
