// What a notification says it is about, pure: the session's own words, so nothing is worded by a model.
// Never the call a permission or a blocked call is for, the secret wanted, or a plan past its title: a
// command can carry a secret, and a lock screen is read by whoever is near it.
import { listTasks } from '../api/read.js';
import { splitSentences } from '../announce/speech-text.js';
import { toolWords } from '../os/ask-lines.js';
import type { PendingAsk, State, StreamItem } from '../shared/protocol.js';
import { endsInQuestion, stripTags } from '../shared/spoken.js';
import { readSpokenTag, stripSpokenTag } from '../shared/spoken-tags.js';
import type { Alert } from './push-track.js';

export interface About {
	// What is wanted, or what came of it: enough alone, when several share one notification.
	lead: string;
	// What it was at, when the session said.
	context: string | null;
}

// A name or a file reads on; anything longer may be a command.
const CODE_NAME_PATTERN = /^[\w./#-]{1,40}$/;

const toPlainLine = (text: string): string =>
	stripTags(text)
		.replace(/```[\s\S]*?(?:```|$)/g, ' ')
		.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_code, _marks, code: string) =>
			CODE_NAME_PATTERN.test(code.trim()) ? code.trim() : '…',
		)
		.replace(/!?\[([^[\]]*)\]\([^()\s]*\)/g, '$1')
		.replace(/^\s*(?:[#>]+|[-*])\s+/gm, '')
		.replace(/\*\*|`/g, '')
		.replace(/\s+/g, ' ')
		.trim();

// Words handed to it on the way (a secret's path, an approval) go on with the same work.
const isDevelopersWords = (item: StreamItem): boolean =>
	item.kind === 'user' && !item.isApproval && !item.from;

// The last line it wrote to be heard in the work at hand, never what it said of the work before. Its other
// messages are its own notes, which may spell out the very call it asks for.
const lastLine = (state: State, ref: string): string | null => {
	const stream = state.sessions[ref]?.stream ?? [];
	const asked = stream.findLastIndex(isDevelopersWords);
	const line = stream.slice(asked + 1).findLast((item) => item.kind === 'text' && item.spoken);

	return line?.kind === 'text' && line.spoken ? toPlainLine(line.spoken) || null : null;
};

const taskOf = (state: State, ref: string) => listTasks(state).find((task) => task.ref === ref);

const contextOf = (state: State, ref: string): string | null =>
	[taskOf(state, ref)?.title, lastLine(state, ref)].filter(Boolean).join(': ') || null;

// The question first: a phone shows two or three lines, and a session asks at the end of its own.
const splitQuestion = (text: string): About => {
	const sentences = splitSentences(toPlainLine(text));
	const last = sentences.findLastIndex(endsInQuestion);

	if (last === -1) {
		return { lead: sentences.join(' '), context: null };
	}

	// "Push it? Or wait for the review?" is one question.
	const first = sentences.slice(0, last).findLastIndex((each) => !endsInQuestion(each)) + 1;
	const rest = [...sentences.slice(0, first), ...sentences.slice(last + 1)];

	return { lead: sentences.slice(first, last + 1).join(' '), context: rest.join(' ') || null };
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
	const heading = /^\s*#{1,3}[ \t]+(\S.*)/.exec(plan)?.[1];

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
			const open = ask?.questions.find((each) => !(each.question in (ask.answers ?? {})));

			return { lead: toPlainLine(open?.question ?? '') || 'It has a question for you.', context };
		}
		case 'plan': {
			// Never its last line: that often sums the plan up.
			const title = titleOfPlan(askOf(state, alert, kind)?.plan ?? '');

			return {
				lead: 'Its plan is ready for you to approve.',
				context: title ?? taskOf(state, ref)?.title ?? null,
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

			return about.lead ? about : { lead: 'It stopped to ask you something.', context };
		}
		case 'stopped':
			return { lead: 'Claude stopped with an error. Restart it.', context };
		case 'task': {
			const task = taskOf(state, ref);
			const summary = toPlainLine(task?.summary ?? '');

			return {
				lead: summary || "The task can't go on without you.",
				context: summary ? (task?.title ?? null) : context,
			};
		}
		case 'finished':
			return {
				lead:
					toPlainLine(readSpokenTag(reply)?.text ?? stripSpokenTag(reply)) ||
					'Open it to read the reply.',
				context: taskOf(state, ref)?.title ?? null,
			};
	}
};
