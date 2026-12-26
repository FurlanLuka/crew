// The chat API's reads: the store's State as the wire shapes in schema.ts. Pure, and the one place a
// State field becomes an API field: each is copied by name, so what only the page keeps (the screen,
// notices, a session's internals) never leaks out by accident. Every lookup by a ref from a URL goes
// through `hasOwn`: a ref named `constructor` is no session.
import { isActive, listActiveRefs } from '../shared/active.js';
import {
	baseRef,
	isChatRef,
	isRemoteSetupRef,
	isSetupRef,
	isTaskRef,
	machineOf,
	toTaskRef,
} from '../shared/machine-ref.js';
import { readGivenName, readSessionLabel } from '../shared/machines.js';
import { readMode } from '../shared/modes.js';
import { readShownDraft } from '../shared/spoken-tags.js';
import type {
	Attachment,
	Denial,
	DevServer,
	PendingAsk,
	Session,
	State,
	StreamItem,
	SubagentItem,
} from '../shared/protocol.js';
import { findTask, isTaskClosed, type TaskInfo } from '../shared/tasks.js';
import { modeAfterPlanApproval } from '../state/session-modes.js';
import { isRunning } from '../state/tasks.js';
import type {
	ApiAsk,
	ApiDevServers,
	ApiGroupList,
	ApiMachine,
	ApiSession,
	ApiSessionRuns,
	ApiSessionSummary,
	ApiStreamItem,
	ApiStatus,
	ApiTask,
	ApiTool,
	ApiWorkstream,
	TaskQuery,
} from './schema.js';

// A State record read by a key from outside: its own entries only, never Object.prototype's.
export const ownEntry = <T>(record: Record<string, T>, key: string): T | undefined =>
	Object.hasOwn(record, key) ? record[key] : undefined;

// A remote's setup session is no session here: it never runs, and nothing it left open shows.
export const sessionOf = (state: State, ref: string): Session | undefined =>
	isRemoteSetupRef(ref) ? undefined : ownEntry(state.sessions, ref);

export const listAsks = (state: State): PendingAsk[] =>
	state.asks.filter((ask) => !isRemoteSetupRef(ask.ref));

export const listDenials = (state: State): Denial[] =>
	state.denials.filter((denial) => !isRemoteSetupRef(denial.ref));

// A workstream: a main or plain session crew lists, never a task's or a setup session.
export const isWorkstream = (state: State, ref: string): boolean =>
	Boolean(sessionOf(state, ref)) && !isTaskRef(ref) && !isSetupRef(ref);

const kindOf = (ref: string): ApiSessionSummary['kind'] => {
	if (isSetupRef(ref)) {
		return 'setup';
	}

	if (isTaskRef(ref)) {
		return 'task';
	}

	return isChatRef(ref) ? 'chat' : 'main';
};

export const toApiAsk = (ask: PendingAsk): ApiAsk => {
	const base = { id: ask.id, ref: ask.ref, at: ask.at };

	switch (ask.kind) {
		case 'permission':
			return {
				...base,
				kind: ask.kind,
				toolName: ask.toolName,
				summary: ask.summary,
				input: ask.input,
				suggestions: ask.suggestions,
			};
		case 'question':
			return { ...base, kind: ask.kind, questions: ask.questions, answers: ask.answers ?? {} };
		case 'plan':
			return { ...base, kind: ask.kind, plan: ask.plan };
		case 'command':
			return { ...base, kind: ask.kind, command: ask.command, text: ask.text };
		case 'redirect':
			return { ...base, kind: ask.kind, text: ask.text };
		case 'secret':
			return {
				...base,
				kind: ask.kind,
				to: ask.to,
				what: ask.what,
				fromLabel: ask.fromLabel,
				toLabel: ask.toLabel,
			};
	}
};

// A session's asks: its own, and a secret another session wants of it.
export const isAskOf = (ask: PendingAsk, ref: string): boolean =>
	ask.ref === ref || (ask.kind === 'secret' && ask.to === ref);

const toApiAttachment = ({ id, name, kind, bytes, mediaName }: Attachment) => ({
	id,
	name,
	kind,
	bytes,
	...(mediaName === undefined ? {} : { mediaName }),
});

export const toApiDenial = ({ id, ref, toolName, summary, at }: Denial) => ({
	id,
	ref,
	toolName,
	summary,
	at,
});

const toApiDevServer = ({ name, port, url, state, detail }: DevServer) => ({
	name,
	port,
	url,
	state,
	detail,
});

// Every line copied field by field: what a front end reads is the schema's, never whatever the
// state's item happens to hold (a note, read paths, files).
const toRunItem = (item: SubagentItem): ApiSessionRuns['subagents'][number]['items'][number] => {
	switch (item.kind) {
		case 'text':
			return { id: item.id, at: item.at, kind: item.kind, text: item.text };
		case 'tool':
			return {
				id: item.id,
				at: item.at,
				kind: item.kind,
				name: item.name,
				summary: item.summary,
				...(item.toolUseId === undefined ? {} : { toolUseId: item.toolUseId }),
			};
		case 'tool_result':
			return { id: item.id, at: item.at, kind: item.kind, ok: item.ok, summary: item.summary };
	}
};

const toStreamItem = (item: StreamItem): ApiStreamItem => {
	switch (item.kind) {
		case 'text':
			return {
				id: item.id,
				at: item.at,
				kind: item.kind,
				text: item.text,
				...(item.spoken === undefined ? {} : { spoken: item.spoken }),
			};
		case 'user':
			return {
				id: item.id,
				at: item.at,
				kind: item.kind,
				text: item.text,
				...(item.isApproval ? { isApproval: true as const } : {}),
				...(item.attachments ? { attachments: item.attachments.map(toApiAttachment) } : {}),
				...(item.from === undefined ? {} : { from: item.from }),
			};
		case 'aside':
			return {
				id: item.id,
				at: item.at,
				kind: item.kind,
				question: item.question,
				answer: item.answer,
				status: item.status,
			};
		case 'session_ask':
			return {
				id: item.id,
				at: item.at,
				kind: item.kind,
				requestId: item.requestId,
				request: item.request,
				peer: item.peer,
				...(item.peerRef === undefined ? {} : { peerRef: item.peerRef }),
				text: item.text,
				status: item.status,
				...(item.answer === undefined ? {} : { answer: item.answer }),
			};
		case 'tool':
		case 'tool_result':
			return toRunItem(item);
		case 'diff':
			return {
				id: item.id,
				at: item.at,
				kind: item.kind,
				filePath: item.filePath,
				lines: item.lines,
			};
		case 'notice':
			return { id: item.id, at: item.at, kind: item.kind, text: item.text };
		case 'image':
			return { id: item.id, at: item.at, kind: item.kind, name: item.name, alt: item.alt };
		case 'doc':
			return { id: item.id, at: item.at, kind: item.kind, url: item.url, title: item.title };
	}
};

const toApiSessionSummary = (state: State, session: Session): ApiSessionSummary => ({
	ref: session.ref,
	machine: machineOf(session.ref),
	kind: kindOf(session.ref),
	workstream: baseRef(session.ref),
	label: readSessionLabel(state, session.ref),
	name: readGivenName(state, session.ref) ?? null,
	branch: session.branch,
	status: session.status,
	isActive: isActive(state, session.ref),
	model: session.model,
	mode: readMode(state, session.ref),
	afterPlan: modeAfterPlanApproval(state, session.ref),
	context: session.context,
	costUsd: session.costUsd,
	cwd: session.cwd,
	error: session.error,
	needsUser: session.needsUser,
	askCount: state.asks.filter((ask) => isAskOf(ask, session.ref)).length,
	queuedCount: session.queue.length,
	subagents: session.subagents.map(
		({ taskId, agentType, description, startedAt, step, isBackground }) => ({
			taskId,
			agentType,
			description,
			startedAt,
			step,
			isBackground,
		}),
	),
});

export const listSessions = (state: State): ApiSessionSummary[] =>
	Object.values(state.sessions)
		.filter((session) => !isRemoteSetupRef(session.ref))
		.map((session) => toApiSessionSummary(state, session));

const toApiTask = (state: State, workstream: string, task: TaskInfo): ApiTask => {
	const ref = toTaskRef(workstream, task.n);

	return {
		ref,
		workstream,
		machine: machineOf(workstream),
		n: task.n,
		id: task.id,
		title: task.title,
		...(task.body === undefined ? {} : { body: task.body }),
		status: task.status,
		...(task.summary === undefined ? {} : { summary: task.summary }),
		...(task.facts === undefined ? {} : { facts: task.facts }),
		budget: task.budget,
		rounds: task.rounds,
		isClosed: isTaskClosed(task),
		isHanded: Boolean(task.handed),
		isRunning: isRunning(state, ref),
		...(task.from === undefined ? {} : { from: task.from }),
		created: task.created,
		updated: task.updated,
		...(task.closed === undefined ? {} : { closed: task.closed }),
	};
};

const matchesStatus = (task: ApiTask, statuses: string[] | undefined): boolean => {
	if (!statuses?.length) {
		return true;
	}

	return statuses.some((status) => {
		if (status === 'open') {
			return !task.isClosed;
		}

		if (status === 'closed') {
			return task.isClosed;
		}

		return task.status === status;
	});
};

export const listTasks = (state: State, query: TaskQuery = {}): ApiTask[] =>
	Object.entries(state.tasks)
		.filter(([workstream]) => !query.workstream || workstream === query.workstream)
		.flatMap(([workstream, tasks]) => tasks.map((task) => toApiTask(state, workstream, task)))
		.filter((task) => matchesStatus(task, query.status));

export const findApiTask = (state: State, ref: string): ApiTask | undefined => {
	const workstream = baseRef(ref);
	const task = Object.hasOwn(state.tasks, workstream) ? findTask(state.tasks, ref) : undefined;

	return task ? toApiTask(state, workstream, task) : undefined;
};

interface StreamPageParams {
	before?: string;
	limit: number;
}

// Newest last. An unknown `before` (an item trimmed since) is past the oldest kept: an empty page.
const pageStream = (stream: StreamItem[], { before, limit }: StreamPageParams) => {
	const index = before === undefined ? -1 : stream.findIndex((item) => item.id === before);
	const end = before === undefined ? stream.length : Math.max(index, 0);
	const start = Math.max(0, end - limit);
	const first = stream[start];

	return {
		items: stream.slice(start, end).map(toStreamItem),
		before: start > 0 && first ? first.id : null,
	};
};

interface ReadSessionParams {
	state: State;
	ref: string;
	before?: string;
	limit: number;
}

export const readSession = ({
	state,
	ref,
	before,
	limit,
}: ReadSessionParams): ApiSession | undefined => {
	const session = sessionOf(state, ref);

	if (!session) {
		return undefined;
	}

	return {
		...toApiSessionSummary(state, session),
		asks: state.asks.filter((ask) => isAskOf(ask, ref)).map(toApiAsk),
		denials: state.denials.filter((denial) => denial.ref === ref).map(toApiDenial),
		queue: session.queue.map((queued) => ({
			id: queued.id,
			text: queued.text,
			at: queued.at,
			...(queued.attachments ? { attachments: queued.attachments.map(toApiAttachment) } : {}),
			...(queued.info === undefined ? {} : { info: queued.info }),
			...(queued.isRetry ? { isRetry: true as const } : {}),
		})),
		attachments: (ownEntry(state.attachments, ref) ?? []).map(toApiAttachment),
		compactingSince: session.compactingSince,
		draft: readShownDraft(session.draft),
		models: (session.models ?? []).map(({ id, name, description, resolved }) => ({
			id,
			name,
			description,
			...(resolved === undefined ? {} : { resolved }),
		})),
		commands: session.commands ?? [],
		// A workstream's session (main or plain) shows the workstream's; a task's has none of its own.
		tasks: isWorkstream(state, ref) ? listTasks(state, { workstream: ref }) : [],
		stream: pageStream(session.stream, { before, limit }),
	};
};

export const readSessionRuns = (state: State, ref: string): ApiSessionRuns | undefined => {
	const session = sessionOf(state, ref);

	if (!session) {
		return undefined;
	}

	const running = new Set(session.subagents.map((subagent) => subagent.taskId));

	return {
		ref,
		subagents: session.subagentRuns.map((run) => ({
			taskId: run.taskId,
			toolUseId: run.toolUseId,
			agentType: run.agentType,
			description: run.description,
			startedAt: run.startedAt,
			isRunning: running.has(run.taskId),
			items: run.items.map(toRunItem),
		})),
		peers: session.peerRuns.map((run) => ({
			requestId: run.requestId,
			kind: run.kind,
			fromRef: run.fromRef,
			fromLabel: run.fromLabel,
			text: run.text,
			status: run.status,
			startedAt: run.startedAt,
			settledAt: run.settledAt,
			step: run.step,
			answer: run.answer,
			items: run.items.map(toRunItem),
		})),
	};
};

export const readDevServers = (state: State, workstream: string): ApiDevServers => ({
	workstream,
	isStarting: state.devStarting.includes(workstream),
	servers: (ownEntry(state.devServers, workstream) ?? []).map(toApiDevServer),
});

// Every workstream crew lists, on every machine: the sessions that are neither tasks nor setup.
export const listWorkstreams = (state: State): ApiWorkstream[] =>
	state.order
		.flatMap((ref) => {
			const session = sessionOf(state, ref);

			return session && isWorkstream(state, ref) ? [session] : [];
		})
		.map((session) => ({
			ref: session.ref,
			machine: machineOf(session.ref),
			label: readSessionLabel(state, session.ref),
			name: readGivenName(state, session.ref) ?? null,
			branch: session.branch,
			isChat: Boolean(session.isChat),
			isRepoless: Boolean(session.isRepoless),
			root: session.root ?? null,
			status: session.status,
			isActive: isActive(state, session.ref),
			openTasks: (state.tasks[session.ref] ?? []).filter((task) => !isTaskClosed(task)).length,
			servers: (state.devServers[session.ref] ?? []).map(toApiDevServer),
		}));

export const listTools = (state: State): ApiTool[] =>
	state.tools.map(({ id, name, prompt }) => ({ id, name, prompt }));

export const readStatus = (state: State): ApiStatus => ({
	usage: state.limits,
	notice: state.machineNotice,
});

export const listMachines = (state: State): ApiMachine[] =>
	Object.values(state.machines).map(({ id, name, host, status, detail }) => ({
		id,
		name,
		host,
		status,
		detail,
	}));

// The groups over the active set, in its order: a group sits where its first member does.
// A group with no member listed now (its machine's sessions not reported yet) is left out.
export const listGroups = (state: State): ApiGroupList => {
	const active = listActiveRefs(state);
	const groups = state.groups
		.map(({ id, name, refs }) => ({
			id,
			name,
			members: active.filter((ref) => refs.includes(ref)),
			size: refs.length,
		}))
		.filter((group) => group.members.length > 0)
		.sort(
			(left, right) =>
				active.indexOf(left.members[0] ?? '') - active.indexOf(right.members[0] ?? ''),
		);

	return { groups, active };
};
