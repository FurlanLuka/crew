// What a notification says it is about, pure: the session's own words, so nothing is worded by a model.
// Never the call a permission or a blocked call is for, the secret wanted, or a plan past its title: a
// command can carry a secret, and a lock screen is read by whoever is near it.
import { listTasks } from '../api/read.js';
import { toolWords } from '../os/ask-lines.js';
import type { PendingAsk, State } from '../shared/protocol.js';
import { endsInQuestion, stripTags } from '../shared/spoken.js';
import type { Alert } from './push-track.js';

export interface About {
	// What is wanted, or what came of it: enough alone, when several share one notification.
	lead: string;
	// What it was at, when the session said.
	context: string | null;
}

const toPlainLine = (text: string): string =>
	stripTags(text)
		.replace(/```[\s\S]*?(?:```|$)/g, ' ')
		.replace(/!?\[([^[\]]*)\]\([^()\s]*\)/g, '$1')
		.replace(/^\s*(?:[#>]+|[-*])\s+/gm, '')
		.replace(/\*\*|`/g, '')
		.replace(/\s+/g, ' ')
		.trim();

// Its last message: the line written to be heard when it has one, else the message.
const lastSaid = (state: State, ref: string): string | null => {
	const said = state.sessions[ref]?.stream.findLast((item) => item.kind === 'text');

	return (said && toPlainLine(said.spoken ?? said.text)) || null;
};

const taskOf = (state: State, ref: string) => listTasks(state).find((task) => task.ref === ref);

const contextOf = (state: State, ref: string): string | null => {
	const title = taskOf(state, ref)?.title;
	const said = lastSaid(state, ref);

	return [title, said].filter(Boolean).join(': ') || null;
};

// The question first: a phone shows two or three lines, and a session asks at the end of its own.
const splitQuestion = (text: string): About => {
	const sentences = toPlainLine(text).split(/(?<=[.!?])\s+/);
	const at = sentences.findLastIndex(endsInQuestion);
	const question = sentences[at];

	return question
		? { lead: question, context: sentences.toSpliced(at, 1).join(' ') || null }
		: { lead: sentences.join(' '), context: null };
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
	const heading = /^#{1,3}\s+(.+)$/m.exec(plan)?.[1];

	return (heading && toPlainLine(heading)) || null;
};

export const aboutOf = (state: State, alert: Alert): About => {
	const { ref, kind } = alert;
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
			const title = titleOfPlan(askOf(state, alert, kind)?.plan ?? '');

			return { lead: 'Its plan is ready for you to approve.', context: title ?? context };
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
				lead: lastSaid(state, ref) ?? 'Open it to read the reply.',
				context: taskOf(state, ref)?.title ?? null,
			};
	}
};
