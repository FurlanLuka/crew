// A short name for what someone described aloud: spoken words read badly in a list.
import { createLogger } from '../log.js';
import { withoutFullStop } from '../shared/full-stop.js';
import type { HaikuClient } from './providers/haiku.js';

const log = createLogger('os');

/** Longer than this is a sentence, not a name */
const MAX_NAME_CHARS = 80;

const QUOTES_AROUND = /^["'“”‘’]+|["'“”‘’]+$/g;

/** A model's list mark; crew also takes a name that starts with a dash for a flag */
const LIST_MARK = /^(?:[-–—*•]+\s*)+/;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const withoutListMark = (text: string): string => text.replace(LIST_MARK, '');

/** The words themselves as a name: cut between two words, never mid-word. */
export const clipToName = (words: string): string => {
	const line = withoutFullStop(withoutListMark(oneLine(words)));

	if (line.length <= MAX_NAME_CHARS) {
		return line;
	}

	const cut = line.slice(0, MAX_NAME_CHARS - 1);
	const at = cut.lastIndexOf(' ');

	return `${at > 0 ? cut.slice(0, at) : cut}…`;
};

interface ShortNameParams {
	haiku: HaikuClient;
	words: string;
	label: string;
	turnId: string;
}

/** Never fails: a model that does not answer, or answers with no name, leaves the words clipped. */
export const shortNameOf = async ({
	haiku,
	words,
	label,
	turnId,
}: ShortNameParams): Promise<string> => {
	const own = clipToName(words);

	if (!haiku.name) {
		return own;
	}

	try {
		const line = withoutListMark(oneLine(await haiku.name({ words, label })));
		// A mark can stand inside the quotes too
		const written = withoutFullStop(withoutListMark(line.replace(QUOTES_AROUND, '').trim()));
		const isName = written !== '' && written.length <= MAX_NAME_CHARS;

		log.info('named', { turnId, isName, length: written.length });

		return isName ? written : own;
	} catch (error) {
		log.warn('not named: its words are the name', { turnId, error: String(error) });

		return own;
	}
};
