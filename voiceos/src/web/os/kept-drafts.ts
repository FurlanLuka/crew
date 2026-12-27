// What was typed and not sent, over the reload a tapped notification is: it opens crew at an address,
// and on a phone that is the same tab.
const KEY = 'crew.drafts';

export const readKeptDrafts = (): [string, string][] => {
	try {
		const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');

		sessionStorage.removeItem(KEY);

		return Object.entries(kept ?? {}).filter(
			(entry): entry is [string, string] => typeof entry[1] === 'string',
		);
	} catch {
		return [];
	}
};

export const keepDrafts = (drafts: Map<string, string>): void => {
	try {
		if (drafts.size > 0) {
			sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(drafts)));
		}
	} catch {
		// Blocked storage: a tap loses them.
	}
};
