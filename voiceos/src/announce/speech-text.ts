// What a news line may hold: written for the ear first (bracketed delivery cues, no markup), so a
// line is cleaned before it is shown. The tag grammar is shared/spoken-tags.ts and
// shared/spoken.ts, the same the page reads.
import { ALLOWED_TAGS } from '../shared/spoken.js';

export const countSpokenWords = (text: string): number =>
	text
		.replace(/[^\p{L}\p{N}\s']+/gu, ' ')
		.split(/\s+/)
		.filter(Boolean).length;

const INLINE_CODE_PATTERN = /`[^`]*`/g;
const URL_PATTERN = /https?:\/\/\S+/g;
const MARKDOWN_LINK_PATTERN = /\[([^[\]]+)\]\([^()\s]*\)/g;
// Tag-shaped only, so "a < b" survives; removed whole before the "*_#>" strip leaves its insides.
const MARKUP_PATTERN = /<\/?[a-z][^<>]*>/gi;
const BRACKET_PATTERN = /\[([^[\]]*)\]/g;
const ALLOWED_TAG_NAMES = new Set<string>(ALLOWED_TAGS);

const keepAllowedTag = (_match: string, name: string): string => {
	const tag = name.trim().toLowerCase();

	return ALLOWED_TAG_NAMES.has(tag) ? `[${tag}]` : '';
};

const isFilePath = (word: string): boolean => {
	// A worktree ref like store-front/main is worth saying; a longer path or a file name is noise.
	const bareWord = word.replace(/[.,;:!?)]+$/, '');

	return (
		bareWord.includes('/') && (bareWord.split('/').length > 2 || /\.[a-z0-9]{1,5}$/i.test(bareWord))
	);
};

const SENTENCE_END_PATTERN = /[.!?]["'”’)\]]*$/;
// A period that ends an abbreviation, a version or a list number, not the sentence: "e.g." "(e.g."
// "vs." "v2." "1.". A spoken list reads "1. Run the tests. 2. Push.": the number starts an item.
const FALSE_SENTENCE_END_PATTERN =
	/^["'“‘([]*(?:e\.g|i\.e|vs|mr|mrs|ms|dr|approx|v\d+(?:\.\d+)*|\d{1,2})\.$/i;

const isSentenceEnd = (word: string): boolean =>
	SENTENCE_END_PATTERN.test(word) && !FALSE_SENTENCE_END_PATTERN.test(word);

// Before a lower-case word most marks end nothing: "at 9 a.m. or", "(logs, etc.) and", 'the "Saved!" toast'.
// A bare "?" or "!" does, and a whole word's period: "is done. npm test passes".
const ENDS_ANYWAY_PATTERN = /^[^"'“‘([]*[?!]$|^[\p{L}\p{N}-]{4,}\.$/u;

// Dotted initials end none, whatever follows: "at 9 a.m. Monday", "the U.S. East region".
const INITIALS_PATTERN = /^["'“‘([]*(?:\p{L}\.){2,}$/u;

// Opens a question whatever stands before it: "It runs at 9 a.m. Should I push it?"
const OPENER_PATTERN =
	/^(?:Should|Shall|Do|Does|Did|Can|Could|Would|Is|Are|Was|Were|Have|Has|Want|Which|What|Where|When|Why|How|Who)\b/;

const goesOn = (word: string, next: string): boolean =>
	INITIALS_PATTERN.test(word) ||
	(/^no\.$/i.test(word) && /^\d/.test(next)) ||
	(/^\p{Ll}/u.test(next) && !ENDS_ANYWAY_PATTERN.test(word));

const VERSION_OR_NUMBER_PATTERN = /^(?:v\d+(?:\.\d+)*|\d{1,2})\.$/;

interface EndsSentenceParams {
	word: string;
	next: string;
	// It opens its sentence: "1." there is a list's number.
	isFirst: boolean;
}

const endsSentence = ({ word, next, isFirst }: EndsSentenceParams): boolean =>
	OPENER_PATTERN.test(next) && !isFirst
		? isSentenceEnd(word) || VERSION_OR_NUMBER_PATTERN.test(word)
		: isSentenceEnd(word) && !goesOn(word, next);

export const splitSentences = (text: string): string[] => {
	const words = text.split(/\s+/).filter(Boolean);
	const sentences: string[][] = [[]];

	for (const [index, word] of words.entries()) {
		const sentence = sentences.at(-1);
		const isFirst = sentence?.length === 0;

		sentence?.push(word);

		const next = words[index + 1];

		if (next && endsSentence({ word, next, isFirst })) {
			sentences.push([]);
		}
	}

	return sentences.map((sentence) => sentence.join(' ')).filter(Boolean);
};

const cutAtSentence = (words: string[], cap: number): string => {
	// A line cut mid-sentence loses its point (often its closing question), so the cut lands on a
	// sentence end: the last within the cap when that keeps enough, else the next one within twice
	// the cap. A runaway without one is cut at the cap.
	if (words.length <= cap) {
		return words.join(' ');
	}

	// A toast opens the session, so the rest is a click away: nothing is added to say so.
	const finish = (kept: string[], mark = '') => `${kept.join(' ')}${mark}`;
	const lastEnd = words.slice(0, cap).findLastIndex(isSentenceEnd);

	if (lastEnd + 1 >= cap / 2) {
		return finish(words.slice(0, lastEnd + 1));
	}

	const nextEnd = words.slice(cap, cap * 2).findIndex(isSentenceEnd);

	if (nextEnd !== -1) {
		const end = cap + nextEnd + 1;

		return end === words.length ? words.join(' ') : finish(words.slice(0, end));
	}

	return finish(words.slice(0, cap), '…');
};

// Cleaned whatever the model returned: speech synthesis reads backticks, paths and markup aloud.
export const cleanSpokenText = (text: string, maxWords = 70): string => {
	const words = text
		.replace(INLINE_CODE_PATTERN, '')
		.replace(MARKDOWN_LINK_PATTERN, '$1')
		.replace(URL_PATTERN, '')
		.replace(MARKUP_PATTERN, '')
		.replace(BRACKET_PATTERN, keepAllowedTag)
		.replace(/[*_#>]/g, '')
		.split(/\s+/)
		.filter((word) => word && !isFilePath(word));

	return cutAtSentence(words, maxWords);
};
