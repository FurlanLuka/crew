// What a session waits on, asked aloud while the developer talks with it: they may be listening, not
// looking. A session shows one ask at a time and an ask one question at a time, so only that one is said.
import { isAskOf } from '../api/read.js';
import { cleanSessionLine } from '../announce/turn.js';
import { isRemoteSetupRef } from '../shared/machine-ref.js';
import { newsIdOf } from '../shared/os-tools.js';
import type { PendingAsk, Question, State } from '../shared/protocol.js';
import type { SessionLine } from './session-lines.js';

// Never the call itself: a command can carry a secret, and what speech drops (a path, a flag) is
// what the developer would be allowing unheard.
const TOOL_WORDS: Record<string, string> = {
	Bash: 'run a command',
	Edit: 'change a file',
	MultiEdit: 'change a file',
	NotebookEdit: 'change a file',
	Write: 'write a file',
	WebFetch: 'read a web page',
	WebSearch: 'search the web',
};

export const toolWords = (toolName: string): string => TOOL_WORDS[toolName] ?? 'use a tool';

const listChoices = (labels: string[]): string =>
	labels.length < 2 ? labels.join('') : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`;

const withoutMarks = (text: string): string =>
	text
		.replace(/[*_#>]/g, '')
		.replace(/\s+/g, ' ')
		.trim();

/** Speech leaves out paths, links and code: words that lose some are not worth hearing. */
const isSpeakable = (text: string): boolean => cleanSessionLine(text) === withoutMarks(text);

const wordsOfQuestion = ({ question, options }: Question): string => {
	const labels = options.map((option) => option.label);

	if (!isSpeakable(question)) {
		return 'I have a question for you. It is on screen.';
	}

	if (labels.length === 0) {
		return question.trim();
	}

	return `${question.trim()} ${
		labels.every(isSpeakable) ? `${listChoices(labels)}.` : 'The choices are on screen.'
	}`;
};

const askedNow = (ask: PendingAsk): { part: number; text: string } | null => {
	switch (ask.kind) {
		case 'question': {
			const part = ask.questions.findIndex((each) => !(each.question in (ask.answers ?? {})));
			const question = ask.questions[part];

			return question ? { part, text: wordsOfQuestion(question) } : null;
		}
		case 'permission':
			return {
				part: 0,
				text: `May I ${toolWords(ask.toolName)}? The details are on screen.`,
			};
		case 'plan':
			return { part: 0, text: 'The plan is ready, on screen. Do you approve it?' };
		case 'command':
		case 'redirect':
		case 'secret':
			// Their own command or switch to confirm; a secret is allowed by a click alone
			return null;
	}
};

/** What that session asks at the moment, as a line to say. */
export const readAskLine = (state: State, ref: string, boot: string): SessionLine | null => {
	// The first one, as its card shows them: a secret wanted of it holds back its own
	const ask = state.asks.find((each) => isAskOf(each, ref));
	const asked = ask && !isRemoteSetupRef(ref) ? askedNow(ask) : null;

	if (!ask || !asked) {
		return null;
	}

	// The page reads the session back from the news id by its colons; a remote's ask has its own
	const turn = `ask-${ask.id.replaceAll(':', '_')}`;

	return {
		ref,
		id: newsIdOf(boot, ref, `${turn}-${asked.part}`),
		// Its own: it never takes the place of the finding said just before it
		turn,
		text: cleanSessionLine(asked.text),
		isAsking: true,
	};
};

interface ListNewAskLinesParams {
	before: State;
	state: State;
	boot: string;
}

/** The questions sessions came to between two states, however they got there: a reconnect brings several. */
export const listNewAskLines = ({ before, state, boot }: ListNewAskLinesParams): SessionLine[] => {
	if (before.asks === state.asks) {
		return [];
	}

	return [...new Set(state.asks.map((ask) => ask.ref))].flatMap((ref) => {
		const line = readAskLine(state, ref, boot);

		return line && line.id !== readAskLine(before, ref, boot)?.id ? [line] : [];
	});
};
