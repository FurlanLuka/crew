// The chat API's reads: the store's State as the wire shapes in schema.ts. Pure, browser-safe, and
// the one place a State field becomes an API field, so what voice keeps (spoken lines, listening,
// the kernel's memory) never leaks out by accident.
import { isActive } from '../shared/active.js';
import {
	baseRef,
	isChatRef,
	isSetupRef,
	isTaskRef,
	machineOf,
	toTaskRef,
} from '../shared/machine-ref.js';
import { readSessionLabel } from '../shared/machines.js';
import { readMode } from '../shared/modes.js';
import type { PendingAsk, Session, State, StreamItem } from '../shared/protocol.js';
import { isTaskClosed, type TaskInfo } from '../shared/tasks.js';
import type {
	ApiAsk,
	ApiDevServers,
	ApiMachine,
	ApiSession,
	ApiSessionSummary,
	ApiStreamItem,
	ApiTask,
	ApiTool,
	ApiWorkstream,
	TaskQuery,
} from './schema.js';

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

const toStreamItem = (item: StreamItem): ApiStreamItem => {
	switch (item.kind) {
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
				text: item.text,
				status: item.status,
				...(item.answer === undefined ? {} : { answer: item.answer }),
			};
		default:
			return item;
	}
};

export const toApiSessionSummary = (state: State, session: Session): ApiSessionSummary => ({
	ref: session.ref,
	machine: machineOf(session.ref),
	kind: kindOf(session.ref),
	workstream: baseRef(session.ref),
	label: readSessionLabel(state, session.ref),
	name: state.names[session.ref] ?? session.chatName ?? null,
	branch: session.branch,
	status: session.status,
	isActive: isActive(state, session.ref),
	model: session.model,
	mode: readMode(state, session.ref),
	context: session.context,
	costUsd: session.costUsd,
	error: session.error,
	needsUser: session.needsUser,
	askCount: state.asks.filter((ask) => isAskOf(ask, session.ref)).length,
	queuedCount: session.queue.length,
});

export const listSessions = (state: State): ApiSessionSummary[] =>
	Object.values(state.sessions).map((session) => toApiSessionSummary(state, session));

export const toApiTask = (state: State, workstream: string, task: TaskInfo): ApiTask => {
	const ref = toTaskRef(workstream, task.n);
	const status = state.sessions[ref]?.status;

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
		isRunning: status !== undefined && status !== 'stopped',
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

export const findApiTask = (state: State, ref: string): ApiTask | undefined =>
	listTasks(state, { workstream: baseRef(ref) }).find((task) => task.ref === ref);

interface StreamPageParams {
	before?: string;
	limit: number;
}

// Newest last. An unknown `before` (an item trimmed since) starts from the oldest kept.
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

export interface ReadSessionParams {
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
	const session = state.sessions[ref];

	if (!session) {
		return undefined;
	}

	return {
		...toApiSessionSummary(state, session),
		cwd: session.cwd,
		asks: state.asks.filter((ask) => isAskOf(ask, ref)).map(toApiAsk),
		denials: state.denials.filter((denial) => denial.ref === ref),
		queue: session.queue.map((queued) => ({
			id: queued.id,
			text: queued.text,
			at: queued.at,
			...(queued.attachments ? { attachments: queued.attachments } : {}),
			...(queued.info === undefined ? {} : { info: queued.info }),
			...(queued.isRetry ? { isRetry: true as const } : {}),
		})),
		attachments: state.attachments[ref] ?? [],
		subagents: session.subagents,
		compactingSince: session.compactingSince,
		models: (session.models ?? []).map(({ id, name, description }) => ({ id, name, description })),
		// A main session's are its workstream's; a task's session has none of its own.
		tasks: kindOf(ref) === 'main' ? listTasks(state, { workstream: ref }) : [],
		stream: pageStream(session.stream, { before, limit }),
	};
};

export const readDevServers = (state: State, workstream: string): ApiDevServers => ({
	workstream,
	isStarting: state.devStarting.includes(workstream),
	servers: state.devServers[workstream] ?? [],
});

// Every workstream crew lists, on every machine: the sessions that are neither tasks nor setup.
export const listWorkstreams = (state: State): ApiWorkstream[] =>
	state.order
		.flatMap((ref) => {
			const session = state.sessions[ref];

			return session && !isSetupRef(ref) ? [session] : [];
		})
		.map((session) => ({
			ref: session.ref,
			machine: machineOf(session.ref),
			label: readSessionLabel(state, session.ref),
			name: state.names[session.ref] ?? session.chatName ?? null,
			branch: session.branch,
			isChat: Boolean(session.isChat),
			isRepoless: Boolean(session.isRepoless),
			root: session.root ?? null,
			status: session.status,
			isActive: isActive(state, session.ref),
			openTasks: (state.tasks[session.ref] ?? []).filter((task) => !isTaskClosed(task)).length,
			servers: state.devServers[session.ref] ?? [],
		}));

export const listTools = (state: State): ApiTool[] =>
	state.tools.map(({ id, name, prompt }) => ({ id, name, prompt }));

export const listMachines = (state: State): ApiMachine[] =>
	Object.values(state.machines).map(({ id, name, host, status, detail }) => ({
		id,
		name,
		host,
		status,
		detail,
	}));
