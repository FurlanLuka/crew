// What a request must say before an action may run at all (`said`), and what is left of it once that is
// said: the words that are the action's own text, or none.
import type { ActionSpec } from '../../shared/os-protocol.js';
import { wordsOf } from '../session/dictation.js';
import type { Candidate } from './candidates.js';
import { SOUNDS } from './direct.js';

/** Words that may come between two of a phrase's: "create a quick task" says "create a task" */
const MAX_BETWEEN = 1;

interface Span {
	start: number;
	/** The count of words up to its end */
	end: number;
}

/** Where a phrase is said in the text; null when it is not said. */
const spanOf = (words: string[], phrase: string): Span | null => {
	const [first, ...rest] = wordsOf(phrase).map(({ word }) => word);

	for (const [start, word] of words.entries()) {
		if (word !== first) {
			continue;
		}

		let at = start;
		const isSaid = rest.every((wanted) => {
			const next = words.slice(at + 1, at + 2 + MAX_BETWEEN).indexOf(wanted);

			at += next + 1;

			return next >= 0;
		});

		if (isSaid) {
			return { start, end: at + 1 };
		}
	}

	return null;
};

/** Every one of the phrases the text says. */
const spansOf = (text: string, said: string[]): Span[] => {
	const words = wordsOf(text).map(({ word }) => word);

	return said.flatMap((phrase) => spanOf(words, phrase) ?? []);
};

const askEndOf = (text: string, said: string[]): number | null => {
	const ends = spansOf(text, said).map(({ end }) => end);

	return ends.length > 0 ? Math.min(...ends) : null;
};

export const isAskedFor = (action: ActionSpec, text: string): boolean =>
	!action.said || askEndOf(text, action.said) !== null;

/**
 * Asked of Chat itself: the request opens with it ("new task: …", "I want to add a task"). Deep in a longer
 * message, or put to someone ("can you create a task …"), it is asked of the session being talked with.
 */
const isAskedOfChat = (action: ActionSpec, text: string): boolean => {
	if (!action.said) {
		return true;
	}

	const words = wordsOf(text).map(({ word }) => word);

	return spansOf(text, action.said).some(({ start }) =>
		words
			.slice(0, start)
			.every((word) => word !== 'you' && (ASKING.has(word) || OPENERS.has(word))),
	);
};

interface AskedForParams {
	candidates: Candidate[];
	text: string;
	/** A model's wording of what was heard: it may say what the person did not */
	isReworded: boolean;
	/** Keys the workspace itself just offered: a plain "yes" to them says nothing more */
	offered: string[];
	/** A session on screen takes what is said: what is asked of it is its message */
	isTalking: boolean;
}

/**
 * The candidates these words may mean: an action that must be asked for by name, or
 * in its exact words, is not among the rest.
 */
export const askedFor = ({
	candidates,
	text,
	isReworded,
	offered,
	isTalking,
}: AskedForParams): Candidate[] =>
	candidates.filter(
		(c) =>
			c.kind !== 'action' ||
			(!c.action.exact?.isOnly &&
				(!c.action.said ||
					offered.includes(c.key) ||
					(!isReworded &&
						(isTalking ? isAskedOfChat(c.action, text) : isAskedFor(c.action, text))))),
	);

// Around the text, never the text: "a new task please", "a new task called …", "a new task to …"
const AROUND = new Set([
	...SOUNDS,
	'please',
	'now',
	'here',
	'for',
	'me',
	'us',
	'to',
	'that',
	'which',
	'called',
	'named',
	'and',
	'so',
	'okay',
	'ok',
	'thanks',
	'then',
]);

// What asking for one is made of, besides the phrase itself: "I want to", "can you", "let's"
const ASKING = new Set([
	...AROUND,
	...[
		'i',
		'we',
		'you',
		'can',
		'could',
		'would',
		'like',
		'want',
		'wanna',
		'need',
		'lets',
		"let's",
		'just',
	],
	...['a', 'an', 'the', 'one', 'quick', 'new', 'another'],
]);

// Before a request: "no, add a task", "actually, a new task"
const OPENERS = new Set(['no', 'yes', 'yeah', 'also', 'actually', 'hey', 'well']);

/** Nothing but the words that ask for it: no text of its own. */
const isOnlyAsking = (text: string, said: string[]): boolean => {
	const phrases = new Set(said.flatMap((phrase) => wordsOf(phrase).map(({ word }) => word)));

	return wordsOf(text).every(({ word }) => ASKING.has(word) || phrases.has(word));
};

/** What follows the words that ask for it, as said: "new task: fix the totals" → "fix the totals". */
const afterAskOf = (text: string, said: string[]): string => {
	const words = wordsOf(text);
	const from = askEndOf(text, said) ?? 0;
	const start = words.findIndex(({ word }, index) => index >= from && !AROUND.has(word));

	return start < 0 ? '' : text.slice(words[start]?.at).trim();
};

interface OwnTextParams {
	action: ActionSpec;
	/** The whole request */
	request: string;
	/** The part of it a model pointed out; the whole request when it pointed at none */
	piece: string;
}

/** The words that are the action's own text; empty when the request only asks for the action. */
export const ownTextOf = ({ action, request, piece }: OwnTextParams): string => {
	if (!action.said || !piece) {
		return piece;
	}

	if (piece.trim() === request.trim()) {
		return afterAskOf(piece, action.said);
	}

	// A name may itself say "add a task": only a piece that is all asking is no name
	return isOnlyAsking(piece, action.said) ? '' : piece;
};

/** The first param a request left out that the action asks for, and its question. */
export const unansweredOf = (
	action: ActionSpec,
	args: Record<string, unknown>,
): { field: string; question: string } | null => {
	for (const [field, param] of Object.entries(action.params)) {
		const value = args[field];

		if (param.type === 'text' && param.question && !(typeof value === 'string' && value.trim())) {
			return { field, question: param.question };
		}
	}

	return null;
};
