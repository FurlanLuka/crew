// What the person types over a dictation, between the key press and the server holding it. The server owns
// the text (words said go into it), so the box shows a draft only until the server's text moves past it.
// Texts here are compared trimmed, as the server keeps them.
import { MAX_DICTATION_CHARS } from '../../../shared/os-protocol.js';

/** Typed text goes up once it holds still this long, so a "send" said right after it sends the edit */
export const DRAFT_SETTLE_MS = 250;

export interface DictationDraft {
	/** What the box shows; null shows the server's text */
	text: string | null;
	/** Sent and not yet seen back, oldest first: the server's answer to an older one is not new words */
	pending: readonly string[];
	/** The server's text as last seen */
	server: string;
	/** The connection went before `pending` was seen back: it may have arrived or not */
	isInDoubt: boolean;
}

export const draftOver = (server: string): DictationDraft => ({
	text: null,
	pending: [],
	server,
	isInDoubt: false,
});

export const typed = (draft: DictationDraft, text: string): DictationDraft => ({ ...draft, text });

export const isDraftTooLong = ({ text }: DictationDraft): boolean =>
	text !== null && text.trim().length > MAX_DICTATION_CHARS;

/** What the server has not been told; null when it has, or when it would refuse it. */
export const dueOf = (draft: DictationDraft): string | null => {
	const text = draft.text?.trim();
	const told = draft.isInDoubt ? draft.server : (draft.pending.at(-1) ?? draft.server);

	return text === undefined || text === told || isDraftTooLong(draft) ? null : text;
};

export const sentAs = (draft: DictationDraft, sent: string): DictationDraft => ({
	...draft,
	pending: draft.isInDoubt ? [sent] : [...draft.pending, sent],
	isInDoubt: false,
});

/** The connection went: what was not seen back is due again, unless the server turns out to have it. */
export const unsent = (draft: DictationDraft): DictationDraft => ({
	...draft,
	isInDoubt: draft.isInDoubt || draft.pending.length > 0,
});

/** The words `server` has after `before`; empty when it is not that text with words added. */
const wordsAfter = (before: string, server: string): string =>
	before === '' || server.startsWith(`${before} `) ? server.slice(before.length).trim() : '';

/**
 * The server's text moved. One of the sent texts coming back changes nothing on screen. Anything else is words
 * said (or taken back): the server's text shows, or, while it has yet to see what was typed, the words said
 * are added to that.
 */
export const onServerText = (draft: DictationDraft, server: string): DictationDraft => {
	const seenAt = draft.pending.indexOf(server);

	if (seenAt >= 0) {
		const pending = draft.pending.slice(seenAt + 1);

		return { ...draft, server, pending, isInDoubt: draft.isInDoubt && pending.length > 0 };
	}

	const latest = draft.pending.at(-1);
	// Seen only together with the words said right after it
	const hasLatest = latest === undefined || (latest !== '' && server.startsWith(`${latest} `));

	if (draft.text === null || (hasLatest && draft.text.trim() === (latest ?? draft.server))) {
		return draftOver(server);
	}

	const said = wordsAfter(hasLatest && latest !== undefined ? latest : draft.server, server);

	return {
		text: said ? `${draft.text.trimEnd()} ${said}`.trimStart() : draft.text,
		server,
		pending: hasLatest ? [] : draft.pending,
		isInDoubt: draft.isInDoubt && !hasLatest,
	};
};
