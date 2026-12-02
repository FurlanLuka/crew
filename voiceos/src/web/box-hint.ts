// Why the words in the box do not go: pure, so the desktop composer and the phone's bar agree.

interface ReadBlockedHintParams {
	draft: string;
	hasSession: boolean;
	// The session on screen waits on its buttons (isAwaitingButtons).
	isAskOpen: boolean;
}

/** The line beside words that stay in the box: no session to take them, or an ask to answer first. */
export const readBlockedHint = ({
	draft,
	hasSession,
	isAskOpen,
}: ReadBlockedHintParams): string | null => {
	const words = draft.trim();

	// A command runs on its own: it needs neither.
	if (!words || words.startsWith('/')) {
		return null;
	}

	if (!hasSession) {
		return 'Open a session to send it';
	}

	return isAskOpen ? 'Answer it with the buttons above' : null;
};
