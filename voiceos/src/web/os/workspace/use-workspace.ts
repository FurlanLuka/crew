import type { Capture } from '../../../shared/os-protocol.js';
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
	DRAFT_SETTLE_MS,
	type DictationDraft,
	draftOver,
	dueOf,
	isDraftTooLong,
	onServerText,
	sentAs,
	typed,
	unsent,
} from './dictation-draft.js';
import type { ClientSnapshot, SessionClient } from './session-client.js';
import { useWorkspaceContext } from './workspace-context.js';

/** The workspace as React sees it: re-renders on every state push, turn caption and data load. */
export function useWorkspace(): ClientSnapshot {
	const { client } = useWorkspaceContext();

	return useSyncExternalStore(client.subscribe, client.getSnapshot);
}

/** The client, for what a layout does: confirm, close, focus, say, undo. Its identity never changes. */
export function useSessionClient(): SessionClient<unknown> {
	return useWorkspaceContext().client;
}

export interface DictationControls {
	/** Which pane, action and field the words go to, and the action's label to name it */
	capture: Capture;
	/** What the text box shows: what was dictated, or the person's own edit of it while they type */
	text: string;
	/** Words being heard right now, not yet part of the text; empty between sentences */
	hearing: string;
	/** The edit is over what a dictation holds: it stays in the box and is not sent */
	isTooLong: boolean;
	/** The text box changed by hand. It goes to the server once it holds still, or on `commit` */
	edit(text: string): void;
	/** Hands an edit to the server (on blur). Speech after it continues from the edited text */
	commit(): void;
	/** Runs the action with the text, edit included */
	send(): void;
	cancel(): void;
}

/**
 * A dictation in progress, for a layout to draw: null while nothing is being dictated. Nothing is said back
 * during one, so the layout is the only place the person sees that their words are being taken.
 */
export function useDictation(): DictationControls | null {
	const { view, turn, connection } = useWorkspace();
	const client = useSessionClient();
	const capture = view?.capture ?? null;
	const serverText = capture?.text ?? '';
	const [draft, setDraft] = useState<DictationDraft>(() => draftOver(serverText));
	const key = capture ? `${capture.paneId}.${capture.actionId}` : null;

	// An edit belongs to the dictation it was typed into: gone when that changes, not on each word
	useEffect(() => setDraft(draftOver(serverText)), [key]);

	useEffect(() => setDraft((current) => onServerText(current, serverText)), [serverText]);

	useEffect(() => {
		if (connection !== 'open') {
			setDraft(unsent);
		}
	}, [connection]);

	/** False when the server does not hold what the box shows: offline, or too long. */
	const commit = (): boolean => {
		const due = dueOf(draft);

		if (due === null) {
			return !isDraftTooLong(draft);
		}

		const sent = client.setDictation(due);

		if (sent) {
			setDraft((current) => sentAs(current, due));
		}

		return sent;
	};

	// The wait starts again with each key press; what was typed offline goes up once connected
	useEffect(() => {
		if (connection !== 'open' || dueOf(draft) === null) {
			return;
		}

		const timer = setTimeout(commit, DRAFT_SETTLE_MS);

		return () => clearTimeout(timer);
	}, [draft, connection]);

	if (!capture) {
		return null;
	}

	return {
		capture,
		text: draft.text ?? capture.text,
		isTooLong: isDraftTooLong(draft),
		hearing:
			(turn.phase === 'listening' || turn.phase === 'thinking') && turn.via !== 'click'
				? turn.heard
				: '',
		edit: (text) => setDraft((current) => typed(current, text)),
		commit: () => void commit(),
		send: () => {
			if (commit()) {
				client.sendDictation();
			}
		},
		cancel: () => void client.cancelDictation(),
	};
}
