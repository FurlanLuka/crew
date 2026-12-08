// Why the words in the box do not go: pure, so the desktop composer and the phone's bar agree.
import { parseVoiceOsCommand } from './slash-commands.js';

interface ReadBlockedHintParams {
	draft: string;
	// Files wait to go with the next words: they need a session too.
	hasFiles?: boolean;
	hasSession: boolean;
	// The session on screen waits on its buttons (isAwaitingButtons).
	isAskOpen: boolean;
}

/** The line beside words that stay in the box: no session to take them, or an ask to answer first. */
export const readBlockedHint = ({
	draft,
	hasFiles = false,
	hasSession,
	isAskOpen,
}: ReadBlockedHintParams): string | null => {
	const words = draft.trim();

	// Voice OS's own commands run on the page: they need neither. A session's commands go to it.
	if ((!words && !hasFiles) || (words && parseVoiceOsCommand(words, hasSession) !== null)) {
		return null;
	}

	if (!hasSession) {
		return 'Open a session to send it';
	}

	return isAskOpen ? 'Answer it with the buttons above' : null;
};
