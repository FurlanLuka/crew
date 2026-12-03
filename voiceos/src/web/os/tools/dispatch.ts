// The ask sheets the tab borrows from the page dispatch the page's Actions. Here, pure: each one that
// is a session pane's action becomes that action (so a click is the same request as the words that
// say it); the rest (a mode, a model, a file taken back) go to the API directly. Every answer carries
// the id of what its sheet showed (shown), so the mutation refuses it when the pane now holds another.
import type { Args } from '@furlanluka/gen-ui-workspace/protocol';
import type { Action } from '../../../shared/protocol.js';
import { markShown } from './mutations.js';

export interface RunCall {
	actionId: string;
	args?: Args;
}

const answering = (actionId: string, shown: string, message?: string): RunCall => ({
	actionId,
	args: { shown: markShown(shown), ...(message ? { message } : {}) },
});

export const toRunCall = (action: Action): RunCall | null => {
	switch (action.type) {
		case 'answer_permission':
			return action.decision === 'deny'
				? answering('deny', action.askId, action.message)
				: answering(action.decision === 'always' ? 'always' : 'allow', action.askId);
		case 'answer_question': {
			const [entry] = Object.entries(action.answers);

			// The question it showed too: an answer meant for one question never lands on the next.
			return entry
				? {
						actionId: 'answer',
						args: {
							shown: markShown(action.askId),
							shownQuestion: markShown(entry[0]),
							answer: entry[1],
						},
					}
				: null;
		}
		case 'decline_question':
			return answering('decline', action.askId);
		case 'answer_plan':
			return action.isApproved
				? answering('approve_plan', action.askId)
				: answering('reject_plan', action.askId, action.message);
		case 'answer_redirect':
			return action.isApproved
				? answering('approve', action.askId)
				: answering('refuse', action.askId, action.message);
		case 'answer_command':
		case 'answer_peer':
			return answering(action.isApproved ? 'approve' : 'refuse', action.askId);
		case 'allow_denied':
			return answering('allow_denied', action.denialId);
		case 'dismiss_denial':
			return answering('dismiss_denied', action.denialId);
		case 'promote_queued':
			return { actionId: `send_now:${action.queuedId}` };
		case 'cancel_queued':
			return { actionId: `take_back:${action.queuedId}` };
		case 'interrupt':
			return { actionId: 'interrupt' };
		case 'activate':
			return { actionId: 'activate' };
		default:
			return null;
	}
};
