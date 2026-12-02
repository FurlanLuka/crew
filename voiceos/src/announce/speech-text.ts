// What a spoken line may hold: Soniox reads bracketed cues as delivery and anything else aloud, so a
// line is cleaned before it would be said. Copied from shared/spoken.ts when voice left the app:
// this module is parked and must not depend on what the running app keeps or drops.

// Soniox reads these bracketed cues as delivery, not words. Only these: an unknown tag may be read
// aloud, and SSML (<break time="1s"/>) is read aloud as markup.
export const ALLOWED_TAGS = [
	'laughs',
	'chuckles',
	'sighs',
	'pause',
	'warm',
	'reassuringly',
	'excited',
	'curious',
	'relieved',
] as const;

const ALLOWED_TAG_PATTERN = new RegExp(`\\s*\\[(?:${ALLOWED_TAGS.join('|')})\\]`, 'gi');

// Tags are for the voice only: what is stored, counted or matched reads the words.
export const stripTags = (text: string): string => text.replace(ALLOWED_TAG_PATTERN, '').trim();

// A question read aloud often closes on its quote or bracket: 'asks "which one?"'.
export const endsInQuestion = (text: string): boolean => /\?["'”’)\]]*$/.test(stripTags(text));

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
const MORE_ON_SCREEN = 'More on screen.';

const isSentenceEnd = (word: string): boolean =>
	SENTENCE_END_PATTERN.test(word) && !FALSE_SENTENCE_END_PATTERN.test(word);

const cutAtSentence = (words: string[], cap: number): string => {
	// A line cut mid-sentence loses its point (often its closing question), so the cut lands on a
	// sentence end: the last within the cap when that keeps enough, else the next one within twice
	// the cap. A runaway without one is cut at the cap.
	if (words.length <= cap) {
		return words.join(' ');
	}

	const finish = (kept: string[], mark = '') => `${kept.join(' ')}${mark} ${MORE_ON_SCREEN}`;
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

// Only a runaway is cut: the session wrote its line to be heard, closing question included.
const SESSION_LINE_MAX_WORDS = 200;

export const cleanSessionLine = (text: string): string =>
	cleanSpokenText(text, SESSION_LINE_MAX_WORDS);

// A session opens a message for the developer with <spoken>…</spoken>; <spoken asks> marks a
// question it waits on. Only a tag at the very top counts (copied from shared/spoken-tags.ts).
export interface SpokenTag {
	text: string;
	isAsking: boolean;
}

// A session sometimes closes <spoken asks> with </spoken asks>: the same tag.
const LEADING_TAG_PATTERN = /^\s*<spoken(\s+asks)?\s*>([\s\S]*?)<\/spoken(?:\s+asks)?\s*>/i;

export const readSpokenTag = (text: string): SpokenTag | null => {
	const match = LEADING_TAG_PATTERN.exec(text);
	const spoken = match?.[2]?.trim();

	// A line ending in a question waits on the developer even when the session forgot "asks".
	return spoken ? { text: spoken, isAsking: Boolean(match?.[1]) || endsInQuestion(spoken) } : null;
};

export const stripSpokenTag = (text: string): string =>
	text.replace(LEADING_TAG_PATTERN, '').trim();
