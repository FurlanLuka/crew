// What was typed and not sent, over the reload a tapped notification is: it opens crew at an address,
// and on a phone that is the same tab. Words on their way are kept too: seen twice is better than lost.
import { z } from 'zod';

const KEY = 'crew.drafts';

// Each a session's ref and its words.
const keptSchema = z.array(z.tuple([z.string(), z.string()]));

export const readKeptDrafts = (): [string, string][] => {
	try {
		return keptSchema.parse(JSON.parse(sessionStorage.getItem(KEY) ?? '[]'));
	} catch {
		return [];
	}
};

export const forgetKeptDrafts = (): void => {
	try {
		sessionStorage.removeItem(KEY);
	} catch {
		// Blocked storage: nothing was kept.
	}
};

// None left to keep forgets the ones kept before: a page a browser brings back whole was left once already.
export const keepDrafts = (drafts: Map<string, string>): void => {
	if (drafts.size === 0) {
		forgetKeptDrafts();

		return;
	}

	try {
		sessionStorage.setItem(KEY, JSON.stringify([...drafts]));
	} catch {
		// Blocked storage: a tap loses them.
	}
};
