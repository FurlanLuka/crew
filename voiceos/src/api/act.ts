// The chat API's actions: each request is checked against the State it would act on (the ref is
// there, the ask still open, the machine in reach), then becomes the Actions the page would send.
// What they do is the reducer's to decide; remote/mapping.ts takes their effects to another
// machine. Pure.
import { isActive } from '../shared/active.js';
import {
	SETUP_REF,
	baseRef,
	isChatRef,
	isSetupRef,
	isTaskRef,
	toLocalRef,
} from '../shared/machine-ref.js';
import { isKnownMachineRef, isReachable } from '../shared/machines.js';
import { canChooseMode } from '../shared/modes.js';
import type { Action, Input, PendingAsk, SessionMode, State } from '../shared/protocol.js';
import { findTask, isTaskClosed, type ToolWhere } from '../shared/tasks.js';
import { readActionRef } from '../state/machines.js';
import { findNamedRef, toSessionName } from '../state/names.js';
import { normalizeName } from '../state/refs.js';
import { planTypedSend, type TypedSendRefusal } from '../state/typed-send.js';
import { isWorkstream, listAsks, listDenials, ownEntry, sessionOf } from './read.js';
import type { AnswerBody, ApiErrorCode, ToolBody } from './schema.js';

// isQueued: words kept in the session's queue: its machine is out of reach, or it is being activated.
export type ActPlan =
	| { ok: true; inputs: Input[]; isQueued?: true }
	| { ok: false; code: ApiErrorCode; message: string };

export const refuse = (code: ApiErrorCode, message: string): ActPlan => ({
	ok: false,
	code,
	message,
});

export const accept = (...inputs: Input[]): ActPlan => ({ ok: true, inputs });

const refuseWorkstream = (ref: string): ActPlan =>
	refuse('WORKSTREAM_NOT_FOUND', `There is no workstream ${ref}.`);

const refuseUnreachable = (state: State, ref: string): ActPlan | null =>
	isReachable(state, ref) ? null : refuse('UNAVAILABLE', `${ref} is on a machine out of reach.`);

// What the reducer's guardUnreachable gates (an interrupt, a send now, an answer, an allowed call, a
// dev action) on a machine out of reach is refused here by the same rule (readActionRef), never taken
// and then answered with a "not done" notice; words wait in the queue (isQueued). Everything else
// goes through as from the page.
const guardReach = (state: State, plan: ActPlan): ActPlan => {
	if (!plan.ok) {
		return plan;
	}

	for (const input of plan.inputs) {
		const ref = readActionRef(state, input);

		if (ref && !isReachable(state, ref)) {
			if (input.type !== 'send') {
				return refuse('UNAVAILABLE', `${ref} is on a machine out of reach.`);
			}

			return { ...plan, isQueued: true };
		}
	}

	return plan;
};

// --- Sessions ---

export type SessionRequest =
	| { type: 'send'; text: string }
	| { type: 'interrupt' }
	| { type: 'send_queued_now'; queuedId: string }
	| { type: 'take_back_queued'; queuedId: string }
	| { type: 'remove_attachment'; attachmentId: string }
	| { type: 'set_model'; model: string }
	| { type: 'set_mode'; mode: SessionMode }
	| { type: 'reload'; kind: 'plugins' | 'skills'; force?: true | undefined }
	| { type: 'activate' }
	| { type: 'deactivate' }
	| { type: 'rename'; name: string }
	| { type: 'set_color'; color: string | null };

// Only a workstream's session (main or plain) is in the active set: a task runs when it is started. It
// takes its workstream's color too.
const WORKSTREAM_REQUESTS = new Set<SessionRequest['type']>([
	'activate',
	'deactivate',
	'set_color',
]);

const SEND_REFUSALS: Record<TypedSendRefusal, (ref: string) => ActPlan> = {
	empty: () => refuse('INVALID_BODY', 'There are no words to send.'),
	no_session: (ref) => refuse('SESSION_NOT_FOUND', `There is no session ${ref}.`),
	ask_waiting: (ref) => refuse('ASK_WAITING', `${ref} waits on an ask: answer it first.`),
	task_gone: (ref) => refuse('UNAVAILABLE', `The workstream of ${ref} is gone.`),
};

// Typed words as the page's box sends them: the one rule (state/typed-send.ts).
const planSend = (state: State, ref: string, text: string): ActPlan => {
	const plan = planTypedSend(state, ref, text);

	if (!plan.ok) {
		return SEND_REFUSALS[plan.reason](ref);
	}

	return plan.isQueued ? { ok: true, inputs: plan.inputs, isQueued: true } : accept(...plan.inputs);
};

// Reads as a workstream on a machine there is: only crew's own list can say whether it exists. A plain
// session is listed as it is made, and a repo's check has no session.
const isUnlistedWorkstream = (state: State, ref: string): boolean =>
	isKnownMachineRef(state, ref) &&
	!isChatRef(ref) &&
	/^(?!check\/)[^/\s#]+\/[^/\s#]+$/.test(toLocalRef(ref));

// A rename the reducer would not take: no letter or digit left, or the name another session has.
const planRename = (state: State, ref: string, raw: string): ActPlan => {
	if (isSetupRef(ref)) {
		return refuse('INVALID_BODY', 'Setup keeps its name.');
	}

	const name = toSessionName(raw);

	if (name && !normalizeName(name)) {
		return refuse('INVALID_BODY', 'A name needs a letter or a digit.');
	}

	const owner = name ? findNamedRef(state, name) : null;

	if (owner !== null && owner !== ref) {
		return refuse('NAME_TAKEN', `Another session is already called ${name}.`);
	}

	// Already its name: nothing changes, and answering so is the truth.
	if (name && state.names[ref] === name) {
		return refuse('NAME_UNCHANGED', `${ref} is already called ${name}.`);
	}

	return accept({ type: 'rename_session', ref, name });
};

const planSessionRequest = (state: State, ref: string, request: SessionRequest): ActPlan => {
	const session = sessionOf(state, ref);

	// A plain session just removed is already off the list: the name it had is still freed.
	if (
		!session &&
		request.type === 'rename' &&
		!request.name.trim() &&
		Object.hasOwn(state.names, ref)
	) {
		return accept({ type: 'rename_session', ref, name: '' });
	}

	// A workstream crew made moments ago: the next listing has it, and the reducer holds its activation
	// until then (state/active.ts).
	if (!session && request.type === 'activate' && isUnlistedWorkstream(state, ref)) {
		return accept({ type: 'activate', ref });
	}

	if (!session) {
		return refuse('SESSION_NOT_FOUND', `There is no session ${ref}.`);
	}

	// Activating the Crew session starts it again after a crash.
	const isCrewRestart = request.type === 'activate' && ref === SETUP_REF;

	if (WORKSTREAM_REQUESTS.has(request.type) && !isWorkstream(state, ref) && !isCrewRestart) {
		return refuse('WORKSTREAM_NOT_FOUND', `${ref} is not a workstream's session.`);
	}

	switch (request.type) {
		case 'send':
			return planSend(state, ref, request.text);
		// Out of reach, what it is doing is not known here: guardReach says so instead.
		case 'interrupt':
			return session.status === 'running' ||
				session.status === 'blocked' ||
				!isReachable(state, ref)
				? accept({ type: 'interrupt', ref })
				: refuse('NOT_RUNNING', `${ref} is not working on anything.`);
		case 'send_queued_now':
		case 'take_back_queued': {
			if (!session.queue.some((queued) => queued.id === request.queuedId)) {
				return refuse('QUEUED_NOT_FOUND', 'That message is no longer queued.');
			}

			return request.type === 'send_queued_now'
				? accept({ type: 'promote_queued', ref, queuedId: request.queuedId })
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
			return canChooseMode(state, ref)
				? accept({ type: 'set_mode', ref, mode: request.mode, by: 'page' })
				: refuse('MODE_FIXED', 'Setup stays in Auto.');
		// The reducer only says "start it first" to a session with no Claude running.
		case 'reload':
			return (
				refuseUnreachable(state, ref) ??
				(session.status === 'stopped' || session.status === 'starting'
					? refuse('NOT_RUNNING', `${ref} is not started.`)
					: accept({
							type: 'reload_session',
							ref,
							kind: request.kind,
							...(request.force ? { force: true as const } : {}),
						}))
			);
		case 'activate':
			return accept({ type: 'activate', ref });
		case 'deactivate':
			return accept({ type: 'deactivate', ref });
		case 'rename':
			return planRename(state, ref, request.name);
		case 'set_color':
			return accept({ type: 'set_color', ref, color: request.color });
	}
};

export const planSessionAction = (state: State, ref: string, request: SessionRequest): ActPlan =>
	guardReach(state, planSessionRequest(state, ref, request));

// The page's debug note, with the session its tab shows.
export const planDebugNote = (state: State, text: string, ref: string | undefined): ActPlan =>
	ref !== undefined && !sessionOf(state, ref)
		? refuse('SESSION_NOT_FOUND', `There is no session ${ref}.`)
		: accept({ type: 'save_debug_note', text, ...(ref === undefined ? {} : { ref }) });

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
	const ask = listAsks(state).find((pending) => pending.id === askId);

	if (!ask) {
		return refuse('ASK_NOT_OPEN', 'That ask was already answered or is gone.');
	}

	if (ask.kind !== body.kind) {
		return refuse('ASK_KIND_MISMATCH', `That ask is a ${ask.kind}, not a ${body.kind}.`);
	}

	// A secret is read on the machine that holds it: that is the one that must be in reach (the
	// reducer gates no answer_peer, so this one is the API's own).
	if (ask.kind === 'secret') {
		return refuseUnreachable(state, ask.to) ?? accept(toAnswer(ask, body));
	}

	return guardReach(state, accept(toAnswer(ask, body)));
};

export const planAllowDenial = (state: State, denialId: string): ActPlan => {
	const denial = listDenials(state).find((waiting) => waiting.id === denialId);

	if (!denial) {
		return refuse('DENIAL_NOT_FOUND', 'That blocked call is no longer waiting.');
	}

	return guardReach(state, accept({ type: 'allow_denied', denialId }));
};

// "Leave it blocked": the call stays refused and the card goes, on every device.
export const planDismissDenial = (state: State, denialId: string): ActPlan =>
	listDenials(state).some((waiting) => waiting.id === denialId)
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

	const unreachable = refuseUnreachable(state, request.workstream);

	if (unreachable) {
		return unreachable;
	}

	return accept({
		type: 'task_add',
		workstream: request.workstream,
		title: request.title,
		...(request.body ? { body: request.body } : {}),
		...(request.forkMain ? { forkMain: true as const } : {}),
	});
};

type TaskVerb = 'start' | 'stop' | 'hand' | 'close' | 'reopen';

export const planTaskAction = (state: State, ref: string, verb: TaskVerb): ActPlan => {
	const task =
		isTaskRef(ref) && Object.hasOwn(state.tasks, baseRef(ref))
			? findTask(state.tasks, ref)
			: undefined;

	if (!task) {
		return refuse('TASK_NOT_FOUND', `There is no task ${ref}.`);
	}

	// crew runs it on the task's machine: taken now, it would only fail where nobody looks.
	const unreachable = refuseUnreachable(state, baseRef(ref));

	if (unreachable) {
		return unreachable;
	}

	if (verb === 'reopen') {
		return isTaskClosed(task)
			? accept({ type: 'task_reopen', ref })
			: refuse('TASK_OPEN', `Task ${ref} is open already.`);
	}

	if (verb !== 'stop' && isTaskClosed(task)) {
		return refuse('TASK_CLOSED', `Task ${ref} is closed.`);
	}

	return accept({ type: `task_${verb}`, ref });
};

const refuseTool = (toolId: string): ActPlan =>
	refuse('TOOL_NOT_FOUND', `There is no tool ${toolId}.`);

const hasTool = (state: State, toolId: string): boolean =>
	state.tools.some((tool) => tool.id === toolId);

interface ToolRunRequest {
	toolId: string;
	workstream: string;
	where: ToolWhere;
}

// As a new task, or in the main session's own conversation: there its prompt is a message like any other,
// so an inactive session is activated too, and its start sends it.
export const planToolRun = (
	state: State,
	{ toolId, workstream, where }: ToolRunRequest,
): ActPlan => {
	if (!hasTool(state, toolId)) {
		return refuseTool(toolId);
	}

	if (!isWorkstream(state, workstream)) {
		return refuseWorkstream(workstream);
	}

	const run: Input = { type: 'tool_run', toolId, where, workstream };

	if (where === 'task') {
		return refuseUnreachable(state, workstream) ?? accept(run);
	}

	if (!isActive(state, workstream)) {
		return { ok: true, inputs: [run, { type: 'activate', ref: workstream }], isQueued: true };
	}

	const isTakenNow =
		isReachable(state, workstream) && state.sessions[workstream]?.status === 'idle';

	return isTakenNow ? accept(run) : { ok: true, inputs: [run], isQueued: true };
};

// crew keeps tool names unique in any case; told here, as the page hears nothing of a crew command
// that fails after it was taken.
const refuseToolName = (state: State, name: string, ownId?: string): ActPlan | null =>
	state.tools.some(
		(tool) => tool.id !== ownId && tool.name.toLowerCase() === name.trim().toLowerCase(),
	)
		? refuse('NAME_TAKEN', `Another tool is already called ${name}.`)
		: null;

export const planToolAdd = (state: State, { name, prompt }: ToolBody): ActPlan =>
	refuseToolName(state, name) ?? accept({ type: 'tool_add', name, prompt });

export const planToolSet = (state: State, toolId: string, { name, prompt }: ToolBody): ActPlan =>
	hasTool(state, toolId)
		? (refuseToolName(state, name, toolId) ??
			accept({ type: 'tool_set', id: toolId, name, prompt }))
		: refuseTool(toolId);

export const planToolRemove = (state: State, toolId: string): ActPlan =>
	hasTool(state, toolId) ? accept({ type: 'tool_rm', id: toolId }) : refuseTool(toolId);

// --- Status ---

// The notice is named by its words: one that replaced it since was never read, so it stays.
export const planDismissNotice = (state: State, notice: string): ActPlan =>
	state.machineNotice === notice
		? accept({ type: 'dismiss_machine_notice' })
		: refuse('NOTICE_CHANGED', 'That notice is gone, or another one came since.');

// --- Dev servers ---

type DevVerb = 'start' | 'stop' | 'restart';

export const planDevAction = (state: State, workstream: string, verb: DevVerb): ActPlan => {
	if (!isWorkstream(state, workstream)) {
		return refuseWorkstream(workstream);
	}

	return guardReach(state, accept({ type: `dev_${verb}`, ref: workstream }));
};

// Only a server that failed is fixed: the workstream's session gets crew's fix prompt for it. An
// inactive session is activated too, as for typed words: the prompt waits in its queue, and its start
// sends it.
export const planDevFix = (state: State, workstream: string, server: string): ActPlan => {
	if (!isWorkstream(state, workstream)) {
		return refuseWorkstream(workstream);
	}

	const listed = ownEntry(state.devServers, workstream)?.find((each) => each.name === server);

	if (!listed || (listed.state !== 'died' && listed.state !== 'not listening')) {
		return refuse('SERVER_NOT_FOUND', `${workstream} has no failed server ${server}.`);
	}

	const fix: Input = { type: 'fix_dev_servers', ref: workstream, servers: [server] };

	return guardReach(
		state,
		isActive(state, workstream)
			? accept(fix)
			: { ok: true, inputs: [fix, { type: 'activate', ref: workstream }], isQueued: true },
	);
};
