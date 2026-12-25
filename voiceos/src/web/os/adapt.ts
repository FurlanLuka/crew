// The Voice OS tab draws the page's own stream lines and ask sheets; they speak the page's State
// types and dispatch its Actions. Here, pure: the chat API's shapes become those types, and the
// requests the tab makes of the API (tools/dispatch.ts maps a sheet's Action to one of them).
import type { ApiSession, ApiSessionRuns, ApiStreamItem, ToolBody } from '../../api/schema.js';
import type { AsideStatus, PeerRequestStatus, PeerRun, StreamItem } from '../../shared/protocol.js';
import type { ToolWhere } from '../../shared/tasks.js';
import type { StreamView } from '../components/SessionStream.js';
import { readWorkingState } from '../working-line.js';
import type { HttpMethod } from './client.js';
import { ASK_KIND_WORDS } from './look.js';

const ASIDE_STATUSES: readonly AsideStatus[] = ['asking', 'answered', 'queued', 'failed'];
const PEER_STATUSES: readonly PeerRequestStatus[] = [
	'asking',
	'answered',
	'waiting_ok',
	'refused',
	'failed',
];

const oneOf = <T extends string>(values: readonly T[], value: string, fallback: T): T =>
	(values as readonly string[]).includes(value) ? (value as T) : fallback;

export const toStreamItem = (item: ApiStreamItem): StreamItem => {
	switch (item.kind) {
		case 'aside':
			return { ...item, status: oneOf(ASIDE_STATUSES, item.status, 'asking') };
		case 'session_ask':
			return { ...item, status: oneOf(PEER_STATUSES, item.status, 'asking') };
		default:
			return item;
	}
};

// Another session's ask of this one, as the page's exchange card shows its live step.
export const toPeerRun = (run: ApiSessionRuns['peers'][number]): PeerRun => ({
	...run,
	status: oneOf(PEER_STATUSES, run.status, 'asking'),
});

export interface ApiRequest {
	method: HttpMethod;
	path: string;
	body?: unknown;
}

// A ref, an id or a server name as one path segment: "vm1:store/main#2" stays one.
export const part = (value: string): string => encodeURIComponent(value);

type TaskVerb = 'start' | 'stop' | 'hand' | 'close' | 'reopen';
type ServersVerb = 'start' | 'stop' | 'restart';

export const taskRequest = (ref: string, verb: TaskVerb): ApiRequest => ({
	method: 'POST',
	path: `/tasks/${part(ref)}/${verb}`,
});

interface NewTask {
	workstream: string;
	title: string;
	// What it is about: its first message.
	body?: string;
	// It starts from the main session's conversation, compacted.
	isFromMain?: boolean;
}

export const taskCreateRequest = ({
	workstream,
	title,
	body = '',
	isFromMain = false,
}: NewTask): ApiRequest => ({
	method: 'POST',
	path: '/tasks',
	body: {
		workstream,
		title,
		...(body.trim() ? { body: body.trim() } : {}),
		...(isFromMain ? { forkMain: true } : {}),
	},
});

export const serversRequest = (workstream: string, verb: ServersVerb): ApiRequest => ({
	method: 'POST',
	path: `/workstreams/${part(workstream)}/servers/${verb}`,
});

export const fixServerRequest = (workstream: string, server: string): ApiRequest => ({
	method: 'POST',
	path: `/workstreams/${part(workstream)}/servers/${part(server)}/fix`,
});

export const toolRunRequest = (
	toolId: string,
	workstream: string,
	where: ToolWhere,
): ApiRequest => ({
	method: 'POST',
	path: `/tools/${part(toolId)}/run`,
	body: { workstream, where },
});

// A tool saved: a new one, or the one with this id changed.
export const toolSaveRequest = (toolId: string | null, tool: ToolBody): ApiRequest => ({
	method: 'POST',
	path: toolId === null ? '/tools' : `/tools/${part(toolId)}`,
	body: tool,
});

export const toolRemoveRequest = (toolId: string): ApiRequest => ({
	method: 'DELETE',
	path: `/tools/${part(toolId)}`,
});

// Dismissed by its words: another notice that came since is not the one read.
export const dismissNoticeRequest = (notice: string): ApiRequest => ({
	method: 'POST',
	path: '/status/notice/dismiss',
	body: { notice },
});

export const sessionPath = (ref: string): string => `/sessions/${part(ref)}`;

export const activateRequest = (ref: string): ApiRequest => ({
	method: 'POST',
	path: `${sessionPath(ref)}/activate`,
});

// Words for a session: the message box's, the context meter's /compact and /clear, and a send.
export const sendRequest = (ref: string, text: string): ApiRequest => ({
	method: 'POST',
	path: `${sessionPath(ref)}/send`,
	body: { text },
});

// The chat API's session as the page's stream draws it. The words it works on are its last user
// line: the API has no request log.
export const toStreamView = (session: ApiSession): StreamView => {
	const { items } = session.stream;

	const [ask] = session.asks;

	return {
		items: items.map(toStreamItem),
		...(ask ? { waitingOn: ASK_KIND_WORDS[ask.kind] } : {}),
		draft: session.draft,
		compactingSince: session.compactingSince,
		working: readWorkingState({
			status: session.status,
			hasAsk: session.asks.length > 0,
			isCompacting: session.compactingSince !== null,
			hasDraft: session.draft !== '',
			last: items.at(-1),
			askedAt: items.findLast((item) => item.kind === 'user')?.at ?? null,
		}),
	};
};

// What a refusal means for the developer, in the tab's words.
export const describeRefusal = (code: string, message: string): string => {
	switch (code) {
		case 'ASK_NOT_OPEN':
			return 'That was already answered, on another device or by the session.';
		case 'ASK_WAITING':
			return 'It waits on you: answer it first.';
		case 'UNAVAILABLE':
			return message || 'That machine is out of reach.';
		case 'NAME_TAKEN':
			return message || 'That name is taken.';
		case 'NAME_UNCHANGED':
			return 'That is its name already.';
		case 'NOT_ACTIVE':
			return 'Only active sessions go in a group: activate it first.';
		case 'GROUP_NOT_FOUND':
			return 'That group is gone.';
		case 'UNREACHABLE':
			return "Can't reach crew's server. Run crew in a terminal.";
		default:
			return message;
	}
};
