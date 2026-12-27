// What was typed and not sent, over the reload a tapped notification is: it opens crew at an address,
// and on a phone that is the same tab.
import { z } from 'zod';

const KEY = 'crew.drafts';

const keptSchema = z.array(
	z.object({ ref: z.string(), text: z.string(), isMaybeSent: z.boolean() }),
);

export type KeptDraft = z.infer<typeof keptSchema>[number];

export const readKeptDrafts = (): KeptDraft[] => {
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
export const keepDrafts = (drafts: KeptDraft[]): void => {
	if (drafts.length === 0) {
		forgetKeptDrafts();

		return;
	}

	try {
		sessionStorage.setItem(KEY, JSON.stringify(drafts));
	} catch {
		// Blocked storage: a tap loses them.
	}
};
