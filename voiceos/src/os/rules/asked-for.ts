// What a request must say before an action may run at all (`said`), and what is left of it once that is
// said: the words that are the action's own text, or none.
import type { ActionSpec } from '../../shared/os-protocol.js';
import { wordsOf } from '../session/dictation.js';
import type { Candidate } from './candidates.js';
import { SOUNDS } from './direct.js';

/** Words that may come between two of a phrase's: "create a quick task" says "create a task" */
const MAX_BETWEEN = 1;
/** A workstream named first, its hyphens not heard: "in store front main, add a task" */
const MAX_NAME_WORDS = 3;

type Asking = Pick<ActionSpec, 'said' | 'isSaidWhole'>;

interface Span {
	start: number;
	/** The count of words up to its end */
	end: number;
}

/** The words of a text, an apostrophe always the straight one. */
const spokenWordsOf = (text: string): string[] =>
	wordsOf(text).map(({ word }) => word.replaceAll('’', "'"));

/** Where a phrase is said in the text; null when it is not said. */
const spanOf = (words: string[], phrase: string, isWhole = false): Span | null => {
	const [first, ...rest] = wordsOf(phrase).map(({ word }) => word);

	for (const [start, word] of words.entries()) {
		if (word !== first) {
			continue;
		}

		let at = start;
		const isSaid = rest.every((wanted) => {
			const next = words.slice(at + 1, at + 2 + MAX_BETWEEN).indexOf(wanted);
			const between = words.slice(at + 1, at + 1 + next);

			at += next + 1;

			return next >= 0 && (!isWhole || between.every((each) => SOUNDS.has(each)));
		});

		if (isSaid) {
			return { start, end: at + 1 };
		}
	}

	return null;
};

/** Every one of the phrases the text says. */
const spansOf = (text: string, { said = [], isSaidWhole }: Asking): Span[] => {
	const words = wordsOf(text).map(({ word }) => word);

	return said.flatMap((phrase) => spanOf(words, phrase, isSaidWhole) ?? []);
};

const askEndOf = (text: string, asking: Asking): number | null => {
	const ends = spansOf(text, asking).map(({ end }) => end);

	return ends.length > 0 ? Math.min(...ends) : null;
};

export const isAskedFor = (action: ActionSpec, text: string): boolean =>
	!action.said || askEndOf(text, action) !== null;

/**
 * Asked of Chat itself: the request opens with it ("new task: …", "I want to add a task"). Deep in a longer
 * message, put to someone ("can you create a task …"), or about something only the session knows ("create a task
 * for this"), it is asked of the session being talked with.
 */
const isAskedOfChat = (text: string, asking: Asking): boolean => {
	const words = spokenWordsOf(text);

	return spansOf(text, asking).some(
		({ start, end }) => isLeadIn(words.slice(0, start)) && !isOnlyPointing(words.slice(end)),
	);
};

/** Only what comes before a request. "You" is someone else: the session. */
const isLeadIn = (words: string[]): boolean => {
	const others = words.filter((word) => !ASKING.has(word) && !OPENERS.has(word));

	return (
		!words.includes('you') &&
		(others.length === 0 || (others[0] === 'in' && others.length <= 1 + MAX_NAME_WORDS))
	);
};

/** "For this", "with that": its text is what the session has been talking about. */
const isOnlyPointing = (words: string[]): boolean =>
	words.some((word) => POINTERS.has(word)) &&
	words.every((word) => POINTERS.has(word) || AROUND.has(word) || word === 'with');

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
						(isTalking ? isAskedOfChat(text, c.action) : isAskedFor(c.action, text))))),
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

// Around a session's name; never "that" or "me": "set that up" is a request.
const COURTESY = new Set([...SOUNDS, 'please', 'okay', 'ok', 'hey', 'now', 'thanks', 'to', 'the']);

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

// Before a request: "no, add a task", "I'd like to add a task", "I think we need a new task"
const OPENERS = new Set([
	...['no', 'yes', 'yeah', 'also', 'actually', 'hey', 'well', 'alright', 'right', 'great', 'cool'],
	...["i'd", "i'll", "we'd", "we'll", 'let', 'should', 'think', 'maybe', 'please', 'go', 'ahead'],
]);

const POINTERS = new Set(['this', 'that', 'it', 'these', 'those']);

/** Nothing but the words that ask for it: no text of its own. */
const isOnlyAsking = (text: string, { said = [], isSaidWhole }: Asking): boolean => {
	const isAsking = (word: string) => ASKING.has(word) || OPENERS.has(word);

	// A phrase's words mean it only together, and its name without the verb only alone: "Setup please" is no
	// text, "set up a new one" is.
	if (isSaidWhole) {
		const words = spokenWordsOf(text);
		const bare = (all: string[]) => all.filter((word) => !COURTESY.has(word)).join(' ');
		const isName = said.some((phrase) => bare(phrase.split(' ').slice(1)) === bare(words));

		return (
			isName ||
			[null, ...said.map((phrase) => spanOf(words, phrase, true))].some((span) =>
				words.every(
					(word, at) => isAsking(word) || (span !== null && at >= span.start && at < span.end),
				),
			)
		);
	}

	const phrases = new Set(said.flatMap((phrase) => wordsOf(phrase).map(({ word }) => word)));

	return spokenWordsOf(text).every((word) => isAsking(word) || phrases.has(word));
};

/** What follows the words that ask for it, as said: "new task: fix the totals" → "fix the totals". */
const afterAskOf = (text: string, asking: Asking): string => {
	const words = wordsOf(text);
	const from = askEndOf(text, asking) ?? 0;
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
		return afterAskOf(piece, action);
	}

	// A name may itself say "add a task": only a piece that is all asking is no name
	return isOnlyAsking(piece, action) ? '' : piece;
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
