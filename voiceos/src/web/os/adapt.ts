// The Voice OS tab draws the page's own stream lines and ask sheets; they speak the page's State
// types and dispatch its Actions. Here, pure: the chat API's shapes become those types, and an Action
// a sheet dispatches becomes the API request that does the same.
import type { ApiAsk, ApiStreamItem, AnswerBody } from '../../api/schema.js';
import type {
	Action,
	AsideStatus,
	PeerRequestStatus,
	PendingAsk,
	StreamItem,
} from '../../shared/protocol.js';
import type { HttpMethod } from './client.js';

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

export interface ApiRequest {
	method: HttpMethod;
	path: string;
	body?: unknown;
}

const part = (value: string): string => encodeURIComponent(value);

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
				path: `/sessions/${part(action.ref)}/queue/${part(action.queuedId)}/send-now`,
			};
		case 'cancel_queued':
			return {
				method: 'DELETE',
				path: `/sessions/${part(action.ref)}/queue/${part(action.queuedId)}`,
			};
		case 'send':
			return {
				method: 'POST',
				path: `/sessions/${part(action.ref)}/send`,
				body: { text: action.text },
			};
		case 'set_model':
			return {
				method: 'POST',
				path: `/sessions/${part(action.ref)}/model`,
				body: { model: action.model },
			};
		case 'set_mode':
			return {
				method: 'POST',
				path: `/sessions/${part(action.ref)}/mode`,
				body: { mode: action.mode },
			};
		case 'attachment_removed':
			return {
				method: 'DELETE',
				path: `/sessions/${part(action.ref)}/attachments/${part(action.id)}`,
			};
		case 'interrupt':
			return { method: 'POST', path: `/sessions/${part(action.ref)}/interrupt` };
		case 'activate':
			return { method: 'POST', path: `/sessions/${part(action.ref)}/activate` };
		default:
			return null;
	}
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
