// What is typed in the box, kept per screen: words started for one session never follow you into
// another's box, and they are back when you return. Pure, so the desktop box and the phone's agree.
export type Drafts = Readonly<Record<string, string>>;

export type DraftUpdate = string | ((typed: string) => string);

export const readDraft = (drafts: Drafts, screen: string): string => drafts[screen] ?? '';

// An emptied box leaves no entry behind.
export const writeDraft = (drafts: Drafts, screen: string, update: DraftUpdate): Drafts => {
	const next = typeof update === 'function' ? update(readDraft(drafts, screen)) : update;
	const { [screen]: _previous, ...rest } = drafts;

	return next ? { ...rest, [screen]: next } : rest;
};
