// What was typed and not sent, over the reload a tapped notification is: it opens crew at an address,
// and on a phone that is the same tab.
const KEY = 'crew.drafts';

export const readKeptDrafts = (): [string, string][] => {
	try {
		const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');

		return Object.entries(kept ?? {}).filter(
			(entry): entry is [string, string] => typeof entry[1] === 'string',
		);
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
export const keepDrafts = (drafts: [string, string][]): void => {
	if (drafts.length === 0) {
		forgetKeptDrafts();

		return;
	}

	try {
		sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(drafts)));
	} catch {
		// Blocked storage: a tap loses them.
	}
};
