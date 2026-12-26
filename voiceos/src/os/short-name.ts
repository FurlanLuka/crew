// A short name for what someone described aloud: spoken words read badly in a list.
import { createLogger } from '../log.js';
import type { HaikuClient } from './providers/haiku.js';

const log = createLogger('os');

/** Longer than this is a sentence, not a name */
const MAX_NAME_CHARS = 80;

const QUOTES_AROUND = /^["'“”‘’]+|["'“”‘’]+$/g;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The words themselves as a name: cut between two words, never mid-word. */
export const clipToName = (words: string): string => {
	const line = oneLine(words).replace(/(?<!\.)\.$/, '');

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
		const written = oneLine(await haiku.name({ words, label }))
			.replace(QUOTES_AROUND, '')
			.replace(/(?<!\.)\.$/, '');
		const isName = written !== '' && written.length <= MAX_NAME_CHARS;

		log.info('named', { turnId, isName, length: written.length });

		return isName ? written : own;
	} catch (error) {
		log.warn('not named: its words are the name', { turnId, error: String(error) });

		return own;
	}
};
