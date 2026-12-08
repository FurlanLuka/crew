import { endsInQuestion } from './spoken.js';

// A session opens a message for the developer with <spoken>…</spoken>, its line for a future
// narrator; <spoken asks> marks a question it waits on. The page shows that line as the message's
// first line, without the markup. Only a tag at the very top counts: one quoted further down (in
// code, in an explanation) is just text.

export interface SpokenTag {
	text: string;
	isAsking: boolean;
}

// A session sometimes closes <spoken asks> with </spoken asks>: the same tag.
const LEADING_TAG_PATTERN = /^\s*<spoken(\s+asks)?\s*>([\s\S]*?)<\/spoken(?:\s+asks)?\s*>/i;
// Still streaming at the top: the start of "<spoken", or an open tag with its line so far.
const LEADING_OPEN_TAG_PATTERN =
	/^\s*<(?:s(?:p(?:o(?:k(?:e(?:n(?:\s[^>]*)?(?:>[\s\S]*)?)?)?)?)?)?)?$/i;

export const readSpokenTag = (text: string): SpokenTag | null => {
	const match = LEADING_TAG_PATTERN.exec(text);
	const spoken = match?.[2]?.trim();

	// A line ending in a question waits on the developer even when the session forgot "asks".
	return spoken ? { text: spoken, isAsking: Boolean(match?.[1]) || endsInQuestion(spoken) } : null;
};

export const stripSpokenTag = (text: string): string =>
	text.replace(LEADING_TAG_PATTERN, '').trim();

// An open tag at the top of a draft, its line still coming: "<spoken asks>Push it n".
const LEADING_OPEN_LINE_PATTERN = /^\s*<spoken(?:\s+asks)?\s*>([\s\S]*)$/i;
// A closing tag still being written at the end of that line: "…shortly.</spo".
const TRAILING_PARTIAL_CLOSE_PATTERN = /<(?:\/[a-z\s]*)?$/i;

// The page shows a message whole: its spoken line is the first line, only the tag's markup goes.
export const readShownText = (text: string): string => {
	const tag = readSpokenTag(text);
	const body = stripSpokenTag(text);

	if (!tag) {
		return body;
	}

	return body ? `${tag.text}\n\n${body}` : tag.text;
};

// A draft as the page shows it: a spoken line shows as it is written, and a tag's markup never
// flashes up, whole or half typed.
export const readShownDraft = (draft: string): string => {
	if (LEADING_TAG_PATTERN.test(draft)) {
		return readShownText(draft);
	}

	const open = LEADING_OPEN_LINE_PATTERN.exec(draft);

	if (open) {
		return (open[1] ?? '').replace(TRAILING_PARTIAL_CLOSE_PATTERN, '').trim();
	}

	return draft.replace(LEADING_OPEN_TAG_PATTERN, '').trim();
};
