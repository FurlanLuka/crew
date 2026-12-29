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

// With none left too: a page a browser brings back whole kept some when it was left before.
export const keepDrafts = (drafts: Map<string, string>): void => {
	try {
		sessionStorage.setItem(KEY, JSON.stringify([...drafts]));
	} catch {
		// Blocked storage: a tap loses them.
	}
};
