import { type DictationWords, MAX_DICTATION_CHARS } from '../../shared/os-protocol.js';

/**
 * A dictation: speech taken word for word into one field of one action, until the person sends it. Kept
 * pure: what an utterance does to it is decided here, the session only holds it.
 *
 * Explicit: the field's start word opens it ("input", or "input, the build is green"), and while it is open
 * everything said is text. Only its send word, its cancel word and "undo that" are commands, each said as the
 * whole utterance, or last after a real pause ("the build is green … send"). A send inside the sentence
 * ("draft a reply and send it to the team") is text.
 */
export interface Dictation {
	paneId: string;
	actionId: string;
	/** The param the text fills */
	field: string;
	/** What was taken, one piece per utterance, so "undo that" takes back exactly the last one */
	pieces: string[];
	words: DictationWords;
}

/** What one utterance means while dictating. */
export type DictationStep =
	| { kind: 'append'; piece: string }
	/** Words, then the send word after a pause: the words go in, then the text is sent */
	| { kind: 'append_then_send'; piece: string }
	| { kind: 'send' }
	| { kind: 'cancel' }
	| { kind: 'undo' }
	/**
	 * Nothing was said, or there is no room left for it. Also words that end in "undo that" after a pause:
	 * they are taken back as they are said
	 */
	| { kind: 'ignore' };

type CommandKind = 'send' | 'cancel' | 'undo';

/** A word as commands compare it (lower case, no punctuation around it), and where it starts in the text. */
interface Word {
	at: number;
	word: string;
}

const EDGE_MARKS = /^[\s"'“”‘’.,!?;:…\-–—]+|[\s"'“”‘’.,!?;:…\-–—]+$/g;

/** The words of an utterance. Marks standing alone ("-") are no words. */
export const wordsOf = (text: string): Word[] =>
	[...text.matchAll(/\S+/g)].flatMap((match) => {
		const word = match[0].replace(EDGE_MARKS, '').toLowerCase();

		return word ? [{ at: match.index, word }] : [];
	});

/** A declared word as words: "input" or "start writing". */
const phraseOf = (word: string): string[] => wordsOf(word).map((w) => w.word);

const isSame = (words: Word[], phrase: string[]): boolean =>
	phrase.length > 0 &&
	words.length === phrase.length &&
	words.every((w, i) => w.word === phrase[i]);

/**
 * Sounds the hearing puts in front of a command word ("a send", "uh, input", "oh, send"): never text on their
 * own, so a command they lead is still the command.
 */
const FILLERS = new Set([
	'a',
	'an',
	'the',
	'uh',
	'um',
	'uhm',
	'er',
	'ah',
	'oh',
	'and',
	'ok',
	'okay',
	'so',
	'please',
]);
/** "Command dictation" says the start word is meant as one */
const START_LEAD = 'command';
/** In front of the start word only sounds count: "the input is wrong" and "an input box" are what was said */
const START_FILLERS = new Set(['a', 'uh', 'um', 'uhm', 'er', 'ah', 'oh', 'ok', 'okay', 'so']);

const countLeading = (words: Word[], fillers: ReadonlySet<string>): number => {
	const at = words.findIndex((w) => !fillers.has(w.word));

	return at === -1 ? words.length : at;
};

/** Without the fillers in front of a command, and without one "please" after it. */
const bareCommand = (words: Word[]): Word[] => {
	const lead = countLeading(words, FILLERS);
	const bare = lead < words.length ? words.slice(lead) : words;

	return bare.length > 1 && bare.at(-1)?.word === 'please' ? bare.slice(0, -1) : bare;
};

/** Every phrase that is a command: "send" and "send it", "cancel" and "cancel it", and the fixed undo ones. */
const commandsOf = ({
	send,
	cancel,
}: DictationWords): { kind: CommandKind; phrase: string[] }[] => [
	{ kind: 'send', phrase: phraseOf(send) },
	{ kind: 'send', phrase: [...phraseOf(send), 'it'] },
	{ kind: 'cancel', phrase: phraseOf(cancel) },
	{ kind: 'cancel', phrase: [...phraseOf(cancel), 'it'] },
	{ kind: 'undo', phrase: ['undo'] },
	{ kind: 'undo', phrase: ['undo', 'that'] },
	{ kind: 'undo', phrase: ['scratch', 'that'] },
];

const wholeCommandOf = (heard: string, words: DictationWords): CommandKind | null => {
	const said = bareCommand(wordsOf(heard));

	return commandsOf(words).find(({ phrase }) => isSame(said, phrase))?.kind ?? null;
};

/** The whole utterance is the field's send word, fillers aside. */
export const isSendCommand = (heard: string, words: DictationWords): boolean =>
	wholeCommandOf(heard, words) === 'send';

/**
 * A command said last, after a real pause: `pauses` are the word counts after which the person paused. The
 * words before it come back without the comma or dash that set it apart. Null when there are no words before
 * it, or no pause right before it.
 */
const trailingCommandOf = (
	heard: string,
	words: DictationWords,
	pauses: number[],
): { kind: CommandKind; before: string } | null => {
	const all = wordsOf(heard);
	// "…, please send" and "…, send please" are a send too
	const said = all.at(-1)?.word === 'please' ? all.slice(0, -1) : all;

	for (const { kind, phrase } of commandsOf(words)) {
		let cut = said.length - phrase.length;

		if (cut <= 0 || !isSame(said.slice(cut), phrase)) {
			continue;
		}

		// Fillers right before it ("…, a send", "… please send") belong to the command, up to the pause
		while (cut > 1 && !pauses.includes(cut) && FILLERS.has(said[cut - 1]?.word ?? '')) {
			cut -= 1;
		}

		const before = heard
			.slice(0, said[cut]?.at)
			.replace(/[\s,;:\-–—]+$/, '')
			.trim();

		if (pauses.includes(cut) && before) {
			return { kind, before };
		}
	}

	return null;
};

/**
 * The words after the start word, when the utterance starts with it ("input, the build is green" → "the build
 * is green"; "input" alone → ""), with how many words the start word took.
 */
export const afterStartWord = (
	heard: string,
	start: string,
): { rest: string; taken: number } | null => {
	const phrase = phraseOf(start);
	const all = wordsOf(heard);
	// "uh, input" and "a input" open it too: fillers in front, never one the start word itself begins with
	const fillers = Math.min(
		countLeading(all, START_FILLERS),
		Math.max(0, all.length - phrase.length),
	);
	const isLed =
		all[fillers]?.word === START_LEAD &&
		isSame(all.slice(fillers + 1, fillers + 1 + phrase.length), phrase);
	const lead = isLed ? fillers + 1 : fillers;
	const taken = lead + phrase.length;

	if (!isSame(all.slice(lead, taken), phrase)) {
		return null;
	}

	const next = all[taken];

	return { rest: next ? heard.slice(next.at).trim() : '', taken };
};

export const textOf = (dictation: Pick<Dictation, 'pieces'>): string => dictation.pieces.join(' ');

const roomIn = (dictation: Pick<Dictation, 'pieces'>): number =>
	MAX_DICTATION_CHARS - textOf(dictation).length - (dictation.pieces.length ? 1 : 0);

/**
 * One utterance while dictating. `pauses` are the word counts after which the person paused (heard speech
 * only; typed text has none, so only a whole-utterance command is one there).
 */
export const dictationStep = (
	dictation: Dictation,
	heard: string,
	pauses: number[] = [],
): DictationStep => {
	const piece = heard.trim();

	if (!wordsOf(piece).length) {
		return { kind: 'ignore' };
	}

	const whole = wholeCommandOf(piece, dictation.words);

	if (whole) {
		return { kind: whole };
	}

	// A piece that does not fit whole is left out whole: half a sentence is worse than a full field
	const room = roomIn(dictation);
	const trailing = trailingCommandOf(piece, dictation.words, pauses);

	if (trailing?.kind === 'cancel') {
		return { kind: 'cancel' };
	}

	// What does not fit is not sent either: the person would send a message missing its last words
	if (trailing) {
		return trailing.kind === 'send' && trailing.before.length <= room
			? { kind: 'append_then_send', piece: trailing.before }
			: { kind: 'ignore' };
	}

	return piece.length > room ? { kind: 'ignore' } : { kind: 'append', piece };
};

/** Too long for what is left of the text: it was left out whole. */
export const isTooMuch = (dictation: Pick<Dictation, 'pieces'>, heard: string): boolean =>
	roomIn(dictation) < heard.trim().length;

/** The text box edited by hand: one piece from here on, so "undo that" takes the edit back whole. */
export const piecesOf = (text: string): string[] => {
	const whole = text.trim().slice(0, MAX_DICTATION_CHARS);

	return whole ? [whole] : [];
};
