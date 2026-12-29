// What a notification says it is about, pure: the session's own words, so nothing is worded by a model.
// Never the call a permission or a blocked call is for, the secret wanted, or a plan past its title: a
// command can carry a secret, and a lock screen is read by whoever is near it.
import { findApiTask } from '../api/read.js';
import { splitSentences } from '../announce/speech-text.js';
import { toolWords } from '../os/ask-lines.js';
import type { PendingAsk, State } from '../shared/protocol.js';
import { findOpenQuestion } from '../shared/questions.js';
import { endsInQuestion, stripTags } from '../shared/spoken.js';
import { readSpokenTag } from '../shared/spoken-tags.js';
import type { Alert } from './push-track.js';

export interface About {
	// What is wanted, or what came of it: enough alone, when several share one notification.
	lead: string;
	// What it was at, when the session said.
	context: string | null;
}

// "mac.example.com/phone/key", "localhost:3000/x", "www.example.com": one without its "https://".
const BARE_ADDRESS_PATTERN =
	/\b(?:www\.[^\s<>]*|(?:(?:(?:[\w-]+\.)+[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?|[\w.-]+:\d+)[/?][^\s<>]*)[^\s<>.,;:!?)\]"'”’]/gi;

// Never anything marked as code: it may be the command, or a key. Marks that do not pair up leave no way
// to tell which side is code, so then there are no words at all. A web address goes too: it may sign
// someone in, and it cannot be tapped here.
const toPlainLine = (text: string): string => {
	const [prose = ''] = text.split(/`{3}|~{3}|^(?: {4}|\t)/m);
	const plain = prose
		.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '…')
		.replace(/<(code|pre|kbd|samp|tt|var)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '…');

	const isUnpaired =
		(prose.match(/`+/g)?.length ?? 0) % 2 === 1 ||
		/`|<\/(?:code|pre|kbd|samp|tt|var)>/i.test(plain);

	return isUnpaired
		? ''
		: stripTags(plain)
				.replace(/!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
				.replace(/<?\b\w+:\/\/[^\s<>]*[^\s<>.,;:!?)\]"'”’]>?/g, '…')
				.replace(BARE_ADDRESS_PATTERN, '…')
				.replace(/<\/?[a-z][^<>]*>/gi, '')
				.replace(/^[ \t]*(?:[#>]+|[-*])(?:[ \t]+|$)/gm, '')
				.replace(/\*\*/g, '')
				.replace(/\s+/g, ' ')
				.trim();
};

// The last line it wrote to be heard in the work at hand, never what it said of the work before. Its other
// messages are its own notes, which may spell out the very call it asks for.
const lastLine = (state: State, ref: string): string | null => {
	const stream = state.sessions[ref]?.stream ?? [];
	const asked = stream.findLastIndex((item) => item.kind === 'user' && !item.isApproval);
	const line = stream.slice(asked + 1).findLast((item) => item.kind === 'text' && item.spoken);

	return line?.kind === 'text' && line.spoken ? toPlainLine(line.spoken) || null : null;
};

const titleOf = (state: State, ref: string): string | null =>
	toPlainLine(findApiTask(state, ref)?.title ?? '') || null;

// Which task it is, a number saying little on a phone, and what it was at.
const contextOf = (state: State, ref: string, said = lastLine(state, ref)): string | null =>
	[titleOf(state, ref), said].filter(Boolean).join(': ') || null;

// From its question on: a phone shows two or three lines, and a session asks at the end of its own.
const splitQuestion = (text: string): About => {
	const sentences = splitSentences(toPlainLine(text));
	const last = sentences.findLastIndex(endsInQuestion);
	// "Push it? Or wait for the review?" is one question.
	const first = sentences.slice(0, last + 1).findLastIndex((each) => !endsInQuestion(each)) + 1;
	const from = last === -1 ? 0 : first;

	return {
		lead: sentences.slice(from).join(' '),
		context: sentences.slice(0, from).join(' ') || null,
	};
};

const askOf = <K extends PendingAsk['kind']>(
	state: State,
	{ id }: Alert,
	kind: K,
): Extract<PendingAsk, { kind: K }> | undefined =>
	state.asks.find(
		(ask): ask is Extract<PendingAsk, { kind: K }> => ask.kind === kind && id === `ask:${ask.id}`,
	);

const titleOfPlan = (plan: string): string | null => {
	// Its first line alone: further down a "#" may be a step, or a comment in a script.
	const heading = /^(?:[ \t]*\n)* {0,3}#{1,3}[ \t]+(\S.*)/.exec(plan)?.[1];

	return (heading && toPlainLine(heading)) || null;
};

export const aboutOf = (state: State, alert: Alert): About => {
	const { ref, kind, reply = '' } = alert;
	const context = contextOf(state, ref);

	switch (kind) {
		case 'permission': {
			const ask = askOf(state, alert, kind);

			return { lead: `It wants to ${toolWords(ask?.toolName ?? '')}.`, context };
		}
		case 'question': {
			const ask = askOf(state, alert, kind);
			const open = ask && findOpenQuestion(ask)?.question;

			return { lead: toPlainLine(open?.question ?? '') || 'It has a question for you.', context };
		}
		case 'plan': {
			// Never its last line: that often sums the plan up.
			const title = titleOfPlan(askOf(state, alert, kind)?.plan ?? '');

			return {
				lead: 'Its plan is ready for you to approve.',
				context: title ?? titleOf(state, ref),
			};
		}
		case 'secret':
			return {
				lead: 'Another session wants a secret from it. Allow or refuse.',
				context: null,
			};
		case 'blocked':
			return { lead: 'A call it tried was blocked.', context };
		case 'reply': {
			const about = splitQuestion(state.sessions[ref]?.needsUser?.text ?? '');

			return about.lead
				? { ...about, context: contextOf(state, ref, about.context) }
				: { lead: 'It stopped to ask you something.', context };
		}
		case 'stopped':
			return { lead: 'Claude stopped with an error. Restart it.', context };
		case 'task':
			return {
				lead:
					toPlainLine(findApiTask(state, ref)?.summary ?? '') ||
					"The task can't go on without you.",
				// Under crew's own summary of a turn that ended too, which says nothing of the work.
				context,
			};
		case 'finished':
			return {
				lead: toPlainLine(readSpokenTag(reply)?.text ?? reply) || 'Open it to read the reply.',
				context: titleOf(state, ref),
			};
	}
};
