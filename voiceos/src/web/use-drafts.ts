// The box's words for the screen on screen: one draft per screen, held for the tab's life.
import { useCallback, useState } from 'react';
import { type DraftUpdate, type Drafts, readDraft, writeDraft } from './drafts.js';

export const useDraft = (screen: string) => {
	const [drafts, setDrafts] = useState<Drafts>({});
	const setDraft = useCallback(
		(update: DraftUpdate) => setDrafts((all) => writeDraft(all, screen, update)),
		[screen],
	);

	return { screen, draft: readDraft(drafts, screen), setDraft };
};

export type Draft = ReturnType<typeof useDraft>;
