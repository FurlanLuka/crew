// "Open in the conversation": the session's stream loads back to the moment asked for, scrolls to it and
// marks it. A stream that no longer reaches it says so: the changelog has the words.
import { useEffect, useMemo, useState } from 'react';
import type { StreamItem } from '../../../shared/protocol.js';
import { findMoment } from '../../crew/changelog.js';
import { useOsActions } from '../os-context.js';
import { endJump, useJump } from './changelog-store.js';

const MARKED_MS = 4_000;
// Enough for a long day's work; further back than that, reading would hold the page up.
const MAX_PAGES = 12;

interface UseJumpHereParams {
	sessionRef: string;
	items: StreamItem[];
	canLoadEarlier: boolean;
	isLoading: boolean;
	loadEarlier: () => Promise<boolean>;
}

export const useJumpHere = ({
	sessionRef,
	items,
	canLoadEarlier,
	isLoading,
	loadEarlier,
}: UseJumpHereParams): string | null => {
	const { toast } = useOsActions();
	const jump = useJump(sessionRef);
	const [pages, setPages] = useState(0);
	const [markedId, setMarkedId] = useState<string | null>(null);
	const found = useMemo(() => (jump ? findMoment(items, jump.moment) : null), [items, jump]);

	useEffect(() => setPages(0), [jump?.id]);

	useEffect(() => {
		// Nothing listed yet: the session is still being read.
		if (!jump || isLoading || items.length === 0) {
			return;
		}

		if (found) {
			setMarkedId(found);
			endJump(jump.id);

			return;
		}

		const giveUp = () => {
			toast('That part of the conversation is no longer here. The changelog has its words.');
			endJump(jump.id);
		};

		if (!canLoadEarlier || pages >= MAX_PAGES) {
			giveUp();

			return;
		}

		setPages((count) => count + 1);
		void loadEarlier().then((hasCome) => {
			if (!hasCome) {
				giveUp();
			}
		});
	}, [jump, found, isLoading, items.length, canLoadEarlier, pages, loadEarlier, toast]);

	useEffect(() => {
		if (!markedId) {
			return;
		}

		document.querySelector('.stream-item.is-marked')?.scrollIntoView({ block: 'center' });
		const timer = setTimeout(() => setMarkedId(null), MARKED_MS);

		return () => clearTimeout(timer);
	}, [markedId]);

	return markedId;
};
