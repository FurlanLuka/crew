// The answers to the ask a session waits on, as its pane's actions. Each sheet button is one of them
// (dispatch.ts), so a click and the words that say it take one path. The sheet is the confirmation:
// none of them asks again. What must be clicked (always allow, a secret's copy) the mutation refuses
// when said (needsClick).
import {
	type ActionOptions,
	type MaybeAction,
	action,
	param,
} from '@furlanluka/gen-ui-react/define-tool';
import type { z } from 'zod';
import type { ApiAsk } from '../../../api/schema.js';
import { ASK_KIND_WORDS } from '../look.js';
import { answerAsk } from './mutations.js';

// The id a button showed comes with its click: an answer meant for one ask never lands on the next.
// Voice leaves it empty, and the action's own id decides.
export const SHOWN = { shown: param.text('Leave empty') };

// A reason is the person's own words, copied, never written by a model: a plain "deny" said alone
// is no reason, and the mutation drops it (reasonOf).
export const reasonParam = (description: string) => ({
	message: param.text(`${description}, in the person's own words`, { verbatim: true }),
});

export const askActions = (ask: ApiAsk, label: string): MaybeAction[] => {
	const base = { askId: ask.id, label, kind: ask.kind };
	const answer = (
		id: string,
		words: string,
		fields: Partial<z.input<typeof answerAsk.fields>>,
		options: ActionOptions = {},
	) =>
		action(id, words, answerAsk.with({ ...base, ...fields }), {
			...options,
			params: { ...SHOWN, ...options.params },
		});

	switch (ask.kind) {
		case 'permission':
			return [
				answer('allow', `Allow ${ask.toolName} for ${label} this once`, { decision: 'allow' }),
				answer(
					'always',
					`Always allow it for ${label}`,
					{ decision: 'always' },
					{ hint: 'remembers the rule, by a click only' },
				),
				answer(
					'deny',
					`Deny ${ask.toolName} for ${label}`,
					{ decision: 'deny', words: `Deny ${ask.toolName} for ${label}` },
					{ params: reasonParam('Why it was denied') },
				),
			];
		case 'plan':
			return [
				answer('approve_plan', `Approve ${label}'s plan`, { isApproved: true }),
				answer(
					'reject_plan',
					`Reject ${label}'s plan`,
					{ isApproved: false, words: `Reject ${label}'s plan` },
					{ params: reasonParam('What to change') },
				),
			];
		case 'question': {
			const open = ask.questions.find((each) => !(each.question in ask.answers));

			return [
				open &&
					answer(
						'answer',
						`Answer ${label}'s question`,
						{ question: open.question },
						{
							params: {
								shownQuestion: param.text('Leave empty'),
								answer: param.text(
									`The answer to "${open.question}": ${open.options.map((option) => option.label).join(', ')}, or your own words`,
								),
							},
							suggest: false,
						},
					),
				answer('decline', `Decline ${label}'s question`, { decline: true }),
			];
		}
		case 'command':
		case 'redirect':
		case 'secret':
			return [
				answer(
					'approve',
					`Say yes to ${label}`,
					{ isApproved: true },
					{ hint: ASK_KIND_WORDS[ask.kind] },
				),
				answer(
					'refuse',
					`Say no to ${label}`,
					{ isApproved: false, words: `Say no to ${label}` },
					{
						hint: ASK_KIND_WORDS[ask.kind],
						...(ask.kind === 'redirect' ? { params: reasonParam('Why not') } : {}),
					},
				),
			];
	}
};
