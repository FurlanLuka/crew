// The ask sheets the tab borrows from the page dispatch the page's Actions. Here, pure: each one that
// is a session pane's action becomes that action (so a click is the same request as the words that
// say it); the rest (the box's words, a mode, a model, a file taken back) go to the API directly.
// Every answer carries the id of what its sheet showed (shown), so the mutation refuses it when the
// pane now holds another.
import type { Args } from '../../../shared/os-protocol.js';
import type { Action } from '../../../shared/protocol.js';
import { type ApiRequest, part, sendRequest, sessionPath } from '../adapt.js';
import { markShown } from './mutations.js';

export type OsCall =
	| { kind: 'pane'; actionId: string; args?: Args }
	| { kind: 'api'; request: ApiRequest };

const pane = (actionId: string, args?: Args): OsCall => ({
	kind: 'pane',
	actionId,
	...(args ? { args } : {}),
});

const api = (request: ApiRequest): OsCall => ({ kind: 'api', request });

const answering = (actionId: string, shown: string): OsCall =>
	pane(actionId, { shown: markShown(shown) });

// A refusal's reason is a verbatim param: crew's server refuses a click that leaves one unbound
// (MISSING_VALUE), so a button pressed without words sends an empty one, which the mutation drops.
const refusing = (actionId: string, shown: string, message: string | undefined): OsCall =>
	pane(actionId, { shown: markShown(shown), message: message ?? '' });

export const toOsCall = (action: Action): OsCall | null => {
	switch (action.type) {
		case 'answer_permission':
			return action.decision === 'deny'
				? refusing('deny', action.askId, action.message)
				: answering(action.decision === 'always' ? 'always' : 'allow', action.askId);
		case 'answer_question': {
			const [entry] = Object.entries(action.answers);

			// The question it showed too: an answer meant for one question never lands on the next.
			return entry
				? pane('answer', {
						shown: markShown(action.askId),
						shownQuestion: markShown(entry[0]),
						answer: entry[1],
					})
				: null;
		}
		case 'decline_question':
			return answering('decline', action.askId);
		case 'answer_plan':
			return action.isApproved
				? answering('approve_plan', action.askId)
				: refusing('reject_plan', action.askId, action.message);
		case 'answer_redirect':
			return action.isApproved
				? answering('approve', action.askId)
				: refusing('refuse', action.askId, action.message);
		case 'answer_command':
		case 'answer_peer':
			return answering(action.isApproved ? 'approve' : 'refuse', action.askId);
		case 'allow_denied':
			return answering('allow_denied', action.denialId);
		case 'dismiss_denial':
			return answering('dismiss_denied', action.denialId);
		case 'promote_queued':
			return pane(`send_now:${action.queuedId}`);
		case 'cancel_queued':
			return pane(`take_back:${action.queuedId}`);
		case 'interrupt':
			return pane('interrupt');
		case 'activate':
			return pane('activate');
		case 'send':
			return api(sendRequest(action.ref, action.text));
		case 'set_model':
			return api({
				method: 'POST',
				path: `${sessionPath(action.ref)}/model`,
				body: { model: action.model },
			});
		case 'set_mode':
			return api({
				method: 'POST',
				path: `${sessionPath(action.ref)}/mode`,
				body: { mode: action.mode },
			});
		case 'reload_session':
			return api({
				method: 'POST',
				path: `${sessionPath(action.ref)}/reload`,
				body: { kind: action.kind, ...(action.force ? { force: true } : {}) },
			});
		case 'save_debug_note':
			return api({
				method: 'POST',
				path: '/debug-notes',
				body: { text: action.text, ...(action.ref ? { ref: action.ref } : {}) },
			});
		case 'attachment_removed':
			return api({
				method: 'DELETE',
				path: `${sessionPath(action.ref)}/attachments/${part(action.id)}`,
			});
		default:
			return null;
	}
};
