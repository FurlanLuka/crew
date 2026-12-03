// The ask sheets the tab borrows from the page dispatch the page's Actions. Here, pure: each one that
// is a session pane's action becomes that action (so a click is the same request as the words that
// say it); the rest (a mode, a model, a file taken back, the words in the box) go to the API directly.
import type { Args } from '@furlanluka/gen-ui-workspace/protocol';
import type { Action } from '../../../shared/protocol.js';

export interface RunCall {
	actionId: string;
	args?: Args;
}

const withMessage = (actionId: string, message: string | undefined): RunCall =>
	message ? { actionId, args: { message } } : { actionId };

export const toRunCall = (action: Action): RunCall | null => {
	switch (action.type) {
		case 'answer_permission':
			return action.decision === 'deny'
				? withMessage('deny', action.message)
				: { actionId: action.decision === 'always' ? 'always' : 'allow' };
		case 'answer_question': {
			const [entry] = Object.entries(action.answers);

			return entry ? { actionId: 'answer', args: { question: entry[0], answer: entry[1] } } : null;
		}
		case 'decline_question':
			return { actionId: 'decline' };
		case 'answer_plan':
			return action.isApproved
				? { actionId: 'approve_plan' }
				: withMessage('reject_plan', action.message);
		case 'answer_redirect':
			return action.isApproved ? { actionId: 'approve' } : withMessage('refuse', action.message);
		case 'answer_command':
		case 'answer_peer':
			return { actionId: action.isApproved ? 'approve' : 'refuse' };
		case 'allow_denied':
			return { actionId: 'allow_denied' };
		case 'dismiss_denial':
			return { actionId: 'dismiss_denied' };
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
