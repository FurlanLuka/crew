// Requests that need no model: an action's exact words, said alone, run it.
import type { Candidate } from './candidates.js';
import { plainOf, SOUNDS } from './direct.js';

type ActionCandidate = Extract<Candidate, { kind: 'action' }>;

// Said around a command, never part of one. "Don't" and "not" are no such words
const AROUND = new Set([
	...SOUNDS,
	...['please', 'thanks', 'okay', 'ok', 'so', 'and', 'now', 'just'],
	...['can', 'could', 'would', 'you'],
]);

/** The words themselves, without what is only said around them. */
export const commandOf = (text: string): string => {
	const words = plainOf(text).split(' ');
	const start = words.findIndex((word) => !AROUND.has(word));
	const end = words.findLastIndex((word) => !AROUND.has(word));

	return start < 0 ? '' : words.slice(start, end + 1).join(' ');
};

// Two panes offering one action give it one id; what they open after it may differ
const effectOf = ({ action }: ActionCandidate): string => `${action.tool} ${action.id}`;

/**
 * The action a request names in its exact words and nothing else; null when none does, or when the words
 * could mean two different things. The same thing offered by two panes is one.
 */
export const exactlySaid = (candidates: Candidate[], text: string): ActionCandidate | null => {
	const command = commandOf(text);
	const found = candidates.filter(
		(c): c is ActionCandidate =>
			c.kind === 'action' &&
			c.action.exact !== undefined &&
			c.action.exact.words.some((words) => plainOf(words) === command),
	);
	const [first] = found;

	return first && found.every((c) => effectOf(c) === effectOf(first)) ? first : null;
};
