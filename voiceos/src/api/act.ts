// The chat API's actions as the page's own: each request is checked against the State it would act
// on, then becomes the Action the page would send. Nothing here decides what the action does — the
// reducer does, on whichever machine the ref is (remote/mapping.ts routes its effects). Pure.
import { isTaskRef } from '../shared/machine-ref.js';
import type { Action, Input, PendingAsk, SessionMode, State } from '../shared/protocol.js';
import { findTask, isTaskClosed } from '../shared/tasks.js';
import { isNameTaken, toSessionName } from '../state/names.js';
import type { AnswerBody, ApiErrorCode } from './schema.js';

export type ActPlan =
	| { ok: true; inputs: Input[] }
	| { ok: false; code: ApiErrorCode; message: string };

const refuse = (code: ApiErrorCode, message: string): ActPlan => ({ ok: false, code, message });

const accept = (...inputs: Input[]): ActPlan => ({ ok: true, inputs });

// --- Sessions ---

export type SessionRequest =
	| { type: 'send'; text: string }
	| { type: 'interrupt' }
	| { type: 'send_queued_now'; queuedId: string }
	| { type: 'take_back_queued'; queuedId: string }
	| { type: 'set_model'; model: string }
	| { type: 'set_mode'; mode: SessionMode }
	| { type: 'activate' }
	| { type: 'deactivate' }
	| { type: 'rename'; name: string };

export const planSessionAction = (state: State, ref: string, request: SessionRequest): ActPlan => {
	const session = state.sessions[ref];

	if (!session) {
		return refuse('SESSION_NOT_FOUND', `There is no session ${ref}.`);
	}

	switch (request.type) {
		case 'send':
			return accept({ type: 'send', ref, text: request.text });
		case 'interrupt':
			return accept({ type: 'interrupt', ref });
		case 'send_queued_now':
		case 'take_back_queued': {
			if (!session.queue.some((queued) => queued.id === request.queuedId)) {
				return refuse('QUEUED_NOT_FOUND', 'That message is no longer queued.');
			}

			return accept(
				request.type === 'send_queued_now'
					? { type: 'promote_queued', ref, queuedId: request.queuedId }
					: { type: 'cancel_queued', ref, queuedId: request.queuedId },
			);
		}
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

	return accept(toAnswer(ask, body));
};

export const planAllowDenial = (state: State, denialId: string): ActPlan =>
	state.denials.some((denial) => denial.id === denialId)
		? accept({ type: 'allow_denied', denialId })
		: refuse('DENIAL_NOT_FOUND', 'That blocked call is no longer waiting.');

// --- Tasks and tools ---

const isWorkstream = (state: State, ref: string): boolean =>
	Boolean(state.sessions[ref]) && !isTaskRef(ref);

export interface TaskCreateRequest {
	workstream: string;
	title: string;
	body?: string;
	forkMain?: true;
}

export const planTaskCreate = (state: State, request: TaskCreateRequest): ActPlan => {
	if (!isWorkstream(state, request.workstream)) {
		return refuse('WORKSTREAM_NOT_FOUND', `There is no workstream ${request.workstream}.`);
	}

	return accept({
		type: 'task_add',
		workstream: request.workstream,
		title: request.title,
		...(request.body ? { body: request.body } : {}),
		...(request.forkMain ? { forkMain: true as const } : {}),
	});
};

export type TaskVerb = 'start' | 'stop' | 'hand' | 'close';

export const planTaskAction = (state: State, ref: string, verb: TaskVerb): ActPlan => {
	const task = findTask(state.tasks, ref);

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
		return refuse('WORKSTREAM_NOT_FOUND', `There is no workstream ${workstream}.`);
	}

	return accept({ type: 'tool_run', toolId, where: 'task', workstream });
};

// --- Dev servers ---

export type DevVerb = 'start' | 'stop' | 'restart';

export const planDevAction = (state: State, workstream: string, verb: DevVerb): ActPlan => {
	if (!isWorkstream(state, workstream)) {
		return refuse('WORKSTREAM_NOT_FOUND', `There is no workstream ${workstream}.`);
	}

	return accept({ type: `dev_${verb}`, ref: workstream });
};

export interface PlanDevFixParams {
	state: State;
	workstream: string;
	server: string;
	now: number;
}

// The page fixes only what Voice OS offered to; the API names the server, so it makes that offer
// itself (silent) and takes it: the workstream's session gets crew's fix prompt, as from the page.
export const planDevFix = ({ state, workstream, server, now }: PlanDevFixParams): ActPlan => {
	if (!isWorkstream(state, workstream)) {
		return refuse('WORKSTREAM_NOT_FOUND', `There is no workstream ${workstream}.`);
	}

	if (!state.devServers[workstream]?.some((running) => running.name === server)) {
		return refuse('SERVER_NOT_FOUND', `${workstream} has no server ${server} running.`);
	}

	return accept(
		{ type: 'dev_offer', offer: { ref: workstream, servers: [server], at: now } },
		{ type: 'fix_dev', ref: workstream },
	);
};
