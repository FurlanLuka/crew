// The Voice OS tab draws the page's own stream lines and ask sheets; they speak the page's State
// types and dispatch its Actions. Here, pure: the chat API's shapes become those types, and an Action
// a sheet dispatches becomes the API request that does the same.
import type {
	ApiAsk,
	ApiSession,
	ApiSessionRuns,
	ApiStreamItem,
	AnswerBody,
} from '../../api/schema.js';
import type {
	Action,
	AsideStatus,
	PeerRequestStatus,
	PeerRun,
	PendingAsk,
	StreamItem,
} from '../../shared/protocol.js';
import type { StreamView } from '../components/SessionStream.js';
import { readWorkingState } from '../working-line.js';
import type { HttpMethod } from './client.js';
import { ASK_KIND_WORDS } from './look.js';

// What only the server needs (an ask's raw input, a secret's request id) is not on the wire; the
// sheets do not read it.
export const toPendingAsk = (ask: ApiAsk): PendingAsk => {
	switch (ask.kind) {
		case 'permission':
			return { ...ask };
		case 'question':
			return { ...ask, input: {} };
		case 'plan':
			return { ...ask, input: {} };
		case 'command':
			return { ...ask };
		case 'redirect':
			return { ...ask, target: null };
		case 'secret':
			return { ...ask, requestId: '' };
	}
};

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

type TaskVerb = 'start' | 'stop' | 'hand' | 'close';
type ServersVerb = 'start' | 'stop' | 'restart';

export const taskRequest = (ref: string, verb: TaskVerb): ApiRequest => ({
	method: 'POST',
	path: `/tasks/${part(ref)}/${verb}`,
});

export const taskCreateRequest = (workstream: string, title: string): ApiRequest => ({
	method: 'POST',
	path: '/tasks',
	body: { workstream, title },
});

export const serversRequest = (workstream: string, verb: ServersVerb): ApiRequest => ({
	method: 'POST',
	path: `/workstreams/${part(workstream)}/servers/${verb}`,
});

export const fixServerRequest = (workstream: string, server: string): ApiRequest => ({
	method: 'POST',
	path: `/workstreams/${part(workstream)}/servers/${part(server)}/fix`,
});

export const toolRunRequest = (toolId: string, workstream: string): ApiRequest => ({
	method: 'POST',
	path: `/tools/${part(toolId)}/run`,
	body: { workstream },
});

export const sessionPath = (ref: string): string => `/sessions/${part(ref)}`;

export const activateRequest = (ref: string): ApiRequest => ({
	method: 'POST',
	path: `${sessionPath(ref)}/activate`,
});

const answer = (askId: string, body: AnswerBody): ApiRequest => ({
	method: 'POST',
	path: `/asks/${part(askId)}/answer`,
	body,
});

// null: an Action this tab has no API for; it is never dispatched from the sheets it draws.
export const toApiRequest = (action: Action): ApiRequest | null => {
	switch (action.type) {
		case 'answer_permission':
			return answer(action.askId, {
				kind: 'permission',
				decision: action.decision,
				...(action.message ? { message: action.message } : {}),
			});
		case 'answer_question':
			return answer(action.askId, { kind: 'question', answers: action.answers });
		case 'decline_question':
			return answer(action.askId, { kind: 'question', decline: true });
		case 'answer_plan':
			return answer(action.askId, {
				kind: 'plan',
				isApproved: action.isApproved,
				...(action.message ? { message: action.message } : {}),
			});
		case 'answer_command':
			return answer(action.askId, { kind: 'command', isApproved: action.isApproved });
		case 'answer_redirect':
			return answer(action.askId, {
				kind: 'redirect',
				isApproved: action.isApproved,
				...(action.message ? { message: action.message } : {}),
			});
		case 'answer_peer':
			return answer(action.askId, { kind: 'secret', isApproved: action.isApproved });
		case 'allow_denied':
			return { method: 'POST', path: `/denials/${part(action.denialId)}/allow` };
		case 'dismiss_denial':
			return { method: 'POST', path: `/denials/${part(action.denialId)}/dismiss` };
		case 'promote_queued':
			return {
				method: 'POST',
				path: `${sessionPath(action.ref)}/queue/${part(action.queuedId)}/send-now`,
			};
		case 'cancel_queued':
			return {
				method: 'DELETE',
				path: `${sessionPath(action.ref)}/queue/${part(action.queuedId)}`,
			};
		case 'send':
			return {
				method: 'POST',
				path: `${sessionPath(action.ref)}/send`,
				body: { text: action.text },
			};
		case 'set_model':
			return {
				method: 'POST',
				path: `${sessionPath(action.ref)}/model`,
				body: { model: action.model },
			};
		case 'set_mode':
			return {
				method: 'POST',
				path: `${sessionPath(action.ref)}/mode`,
				body: { mode: action.mode },
			};
		case 'attachment_removed':
			return {
				method: 'DELETE',
				path: `${sessionPath(action.ref)}/attachments/${part(action.id)}`,
			};
		case 'interrupt':
			return { method: 'POST', path: `${sessionPath(action.ref)}/interrupt` };
		case 'activate':
			return activateRequest(action.ref);
		default:
			return null;
	}
};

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
		case 'UNREACHABLE':
			return 'Voice OS did not answer. Is crew’s server running?';
		default:
			return message;
	}
};
