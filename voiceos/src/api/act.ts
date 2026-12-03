// The chat API's actions: each request is checked against the State it would act on (the ref is
// there, the ask still open, the machine in reach), then becomes the Actions the page would send.
// What they do is the reducer's to decide; remote/mapping.ts takes their effects to another
// machine. Pure.
import { baseRef, isTaskRef } from '../shared/machine-ref.js';
import { canRun, isActive } from '../shared/active.js';
import { isReachable } from '../shared/machines.js';
import type { Action, Input, PendingAsk, SessionMode, State } from '../shared/protocol.js';
import { findTask, isTaskClosed } from '../shared/tasks.js';
import { holdsTypedWords } from '../state/asks.js';
import { decideDelivery } from '../state/delivery.js';
import { isNameTaken, toSessionName } from '../state/names.js';
import { isWorkstream, ownEntry, sessionOf } from './read.js';
import type { AnswerBody, ApiErrorCode } from './schema.js';

// isQueued: words kept in the session's queue: its machine is out of reach, or it is being activated.
export type ActPlan =
	| { ok: true; inputs: Input[]; isQueued?: true }
	| { ok: false; code: ApiErrorCode; message: string };

const refuse = (code: ApiErrorCode, message: string): ActPlan => ({ ok: false, code, message });

const accept = (...inputs: Input[]): ActPlan => ({ ok: true, inputs });

const refuseWorkstream = (ref: string): ActPlan =>
	refuse('WORKSTREAM_NOT_FOUND', `There is no workstream ${ref}.`);

// The reducer refuses what its guardUnreachable gates (an interrupt, a send now, an answer,
// an allowed call, a dev action) when the machine is out of reach; the API says so in its answer.
// Everything else goes through as from the page.
const refuseUnreachable = (state: State, ref: string): ActPlan | null =>
	isReachable(state, ref) ? null : refuse('UNAVAILABLE', `${ref} is on a machine out of reach.`);

// --- Sessions ---

export type SessionRequest =
	| { type: 'send'; text: string }
	| { type: 'interrupt' }
	| { type: 'send_queued_now'; queuedId: string }
	| { type: 'take_back_queued'; queuedId: string }
	| { type: 'remove_attachment'; attachmentId: string }
	| { type: 'set_model'; model: string }
	| { type: 'set_mode'; mode: SessionMode }
	| { type: 'activate' }
	| { type: 'deactivate' }
	| { type: 'rename'; name: string };

// Only a workstream's session (main or plain) is in the active set: a task runs when it is started,
// and a setup session lives in Set up.
const ACTIVE_SET_REQUESTS = new Set<SessionRequest['type']>(['activate', 'deactivate']);

// Typed words as the page's box sends them (router.ts routeTyped): never an answer to what the
// session waits on, aside on "by the way" to a working session, and an inactive workstream's
// session activated so its start sends them.
const planSend = (state: State, ref: string, raw: string): ActPlan => {
	const text = raw.trim();

	if (!text) {
		return refuse('INVALID_BODY', 'There are no words to send.');
	}

	if (holdsTypedWords(state, ref, text)) {
		return refuse('ASK_WAITING', `${ref} waits on an ask: answer it first.`);
	}

	if (isTaskRef(ref) && !canRun(state, ref)) {
		return refuse('UNAVAILABLE', `The workstream of ${ref} is gone.`);
	}

	const status = sessionOf(state, ref)?.status ?? 'stopped';
	const isAside = decideDelivery({ status, utterance: text }) === 'aside';
	const send: Input = { type: 'send', ref, text, ...(isAside ? { aside: true as const } : {}) };

	// The reducer keeps the words in its queue until the machine is back, or the session's start
	// sends them: taken, not refused.
	if (isWorkstream(state, ref) && !isActive(state, ref)) {
		return { ok: true, inputs: [send, { type: 'activate', ref }], isQueued: true };
	}

	return isReachable(state, ref) ? accept(send) : { ok: true, inputs: [send], isQueued: true };
};

export const planSessionAction = (state: State, ref: string, request: SessionRequest): ActPlan => {
	const session = sessionOf(state, ref);

	if (!session) {
		return refuse('SESSION_NOT_FOUND', `There is no session ${ref}.`);
	}

	if (ACTIVE_SET_REQUESTS.has(request.type) && !isWorkstream(state, ref)) {
		return refuse('WORKSTREAM_NOT_FOUND', `${ref} is not a workstream's session.`);
	}

	switch (request.type) {
		case 'send':
			return planSend(state, ref, request.text);
		case 'interrupt':
			return refuseUnreachable(state, ref) ?? accept({ type: 'interrupt', ref });
		case 'send_queued_now':
		case 'take_back_queued': {
			if (!session.queue.some((queued) => queued.id === request.queuedId)) {
				return refuse('QUEUED_NOT_FOUND', 'That message is no longer queued.');
			}

			return request.type === 'send_queued_now'
				? (refuseUnreachable(state, ref) ??
						accept({ type: 'promote_queued', ref, queuedId: request.queuedId }))
				: accept({ type: 'cancel_queued', ref, queuedId: request.queuedId });
		}
		case 'remove_attachment':
			return (ownEntry(state.attachments, ref) ?? []).some(
				(attachment) => attachment.id === request.attachmentId,
			)
				? accept({ type: 'attachment_removed', ref, id: request.attachmentId })
				: refuse('ATTACHMENT_NOT_FOUND', 'That file is no longer waiting to be sent.');
		case 'set_model':
			return accept({ type: 'set_model', ref, model: request.model });
		case 'set_mode':
			return accept({ type: 'set_mode', ref, mode: request.mode, by: 'page' });
		case 'activate':
			return accept({ type: 'activate', ref });
		case 'deactivate':
			return accept({ type: 'deactivate', ref });
		case 'rename': {
			const name = toSessionName(request.name);

			if (name && isNameTaken(state, ref, name)) {
				return refuse('NAME_TAKEN', `Another session is already called ${name}.`);
			}

			return accept({ type: 'rename_session', ref, name });
		}
	}
};

// --- Asks ---

const toAnswer = (ask: PendingAsk, body: AnswerBody): Action => {
	switch (body.kind) {
		case 'permission':
			return {
				type: 'answer_permission',
				askId: ask.id,
				decision: body.decision,
				...(body.message ? { message: body.message } : {}),
			};
		case 'question':
			return body.answers
				? { type: 'answer_question', askId: ask.id, answers: body.answers }
				: { type: 'decline_question', askId: ask.id };
		case 'plan':
			return {
				type: 'answer_plan',
				askId: ask.id,
				isApproved: body.isApproved,
				...(body.message ? { message: body.message } : {}),
			};
		case 'command':
			return { type: 'answer_command', askId: ask.id, isApproved: body.isApproved };
		case 'redirect':
			return {
				type: 'answer_redirect',
				askId: ask.id,
				isApproved: body.isApproved,
				...(body.message ? { message: body.message } : {}),
			};
		case 'secret':
			return { type: 'answer_peer', askId: ask.id, isApproved: body.isApproved };
	}
};

// An answer names its ask: one already answered (from another device) or gone is refused, never
// carried to whatever the session asks next.
export const planAnswer = (state: State, askId: string, body: AnswerBody): ActPlan => {
	const ask = state.asks.find((pending) => pending.id === askId);

	if (!ask) {
		return refuse('ASK_NOT_OPEN', 'That ask was already answered or is gone.');
	}

	if (ask.kind !== body.kind) {
		return refuse('ASK_KIND_MISMATCH', `That ask is a ${ask.kind}, not a ${body.kind}.`);
	}

	// A secret is read on the machine that holds it: that is the one that must be in reach.
	const holder = ask.kind === 'secret' ? ask.to : ask.ref;

	return refuseUnreachable(state, holder) ?? accept(toAnswer(ask, body));
};

export const planAllowDenial = (state: State, denialId: string): ActPlan => {
	const denial = state.denials.find((waiting) => waiting.id === denialId);

	if (!denial) {
		return refuse('DENIAL_NOT_FOUND', 'That blocked call is no longer waiting.');
	}

	return refuseUnreachable(state, denial.ref) ?? accept({ type: 'allow_denied', denialId });
};

// "Leave it blocked": the call stays refused and the card goes, on every device.
export const planDismissDenial = (state: State, denialId: string): ActPlan =>
	state.denials.some((waiting) => waiting.id === denialId)
		? accept({ type: 'dismiss_denial', denialId })
		: refuse('DENIAL_NOT_FOUND', 'That blocked call is no longer waiting.');

// --- Tasks and tools ---

interface TaskCreateRequest {
	workstream: string;
	title: string;
	body?: string;
	forkMain?: true;
}

export const planTaskCreate = (state: State, request: TaskCreateRequest): ActPlan => {
	if (!isWorkstream(state, request.workstream)) {
		return refuseWorkstream(request.workstream);
	}

	return accept({
		type: 'task_add',
		workstream: request.workstream,
		title: request.title,
		...(request.body ? { body: request.body } : {}),
		...(request.forkMain ? { forkMain: true as const } : {}),
	});
};

type TaskVerb = 'start' | 'stop' | 'hand' | 'close';

export const planTaskAction = (state: State, ref: string, verb: TaskVerb): ActPlan => {
	const task =
		isTaskRef(ref) && Object.hasOwn(state.tasks, baseRef(ref))
			? findTask(state.tasks, ref)
			: undefined;

	if (!task) {
		return refuse('TASK_NOT_FOUND', `There is no task ${ref}.`);
	}

	if (verb !== 'stop' && isTaskClosed(task)) {
		return refuse('TASK_CLOSED', `Task ${ref} is closed.`);
	}

	return accept({ type: `task_${verb}`, ref });
};

// A saved tool from the API always runs as a task, never in the main session's conversation.
export const planToolRun = (state: State, toolId: string, workstream: string): ActPlan => {
	if (!state.tools.some((tool) => tool.id === toolId)) {
		return refuse('TOOL_NOT_FOUND', `There is no tool ${toolId}.`);
	}

	if (!isWorkstream(state, workstream)) {
		return refuseWorkstream(workstream);
	}

	return accept({ type: 'tool_run', toolId, where: 'task', workstream });
};

// --- Dev servers ---

type DevVerb = 'start' | 'stop' | 'restart';

export const planDevAction = (state: State, workstream: string, verb: DevVerb): ActPlan => {
	if (!isWorkstream(state, workstream)) {
		return refuseWorkstream(workstream);
	}

	return refuseUnreachable(state, workstream) ?? accept({ type: `dev_${verb}`, ref: workstream });
};

// Only a server that failed is fixed: the workstream's session gets crew's fix prompt for it.
export const planDevFix = (state: State, workstream: string, server: string): ActPlan => {
	if (!isWorkstream(state, workstream)) {
		return refuseWorkstream(workstream);
	}

	const listed = ownEntry(state.devServers, workstream)?.find((each) => each.name === server);

	if (!listed || (listed.state !== 'died' && listed.state !== 'not listening')) {
		return refuse('SERVER_NOT_FOUND', `${workstream} has no failed server ${server}.`);
	}

	return (
		refuseUnreachable(state, workstream) ??
		accept({ type: 'fix_dev_servers', ref: workstream, servers: [server] })
	);
};
