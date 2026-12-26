/** After a tool result, a click, typed text or an announcement, Omnio usually speaks within this long. */
export const REPLY_WAIT_MS = 6_000;
/** Words that went to a session get no reply of Omnio's own; one it starts all the same is out by then. */
export const DELIVERED_WAIT_MS = 2_000;
/** Omnio has finished sending a message; the browser may still be playing it. Its "done" ends this early. */
export const PLAYBACK_TAIL_MS = 15_000;
/** Words heard this long ago with no message since: an abandoned utterance (a cough, noise), not someone talking. */
export const HEARING_STALE_MS = 8_000;

/** Whether anyone is talking on the voice line, kept pure so its rules are tested without a socket. */
export interface QuietState {
	/** When the person was last heard mid-utterance, or null once their message landed */
	heardAt: number | null;
	/** The message Omnio is sending audio for, until it ends */
	speakingIndex: number | null;
	playingUntil: number;
	replyUntil: number;
}

export const EMPTY_QUIET: QuietState = {
	heardAt: null,
	speakingIndex: null,
	playingUntil: 0,
	replyUntil: 0,
};

export type QuietEvent =
	| { type: 'heard'; text: string }
	| { type: 'reply_due' }
	| { type: 'delivered' }
	| { type: 'audio'; index: number }
	| { type: 'message_end' }
	| { type: 'message_cancel' }
	| { type: 'played'; done: boolean };

export const foldQuiet = (state: QuietState, event: QuietEvent, now: number): QuietState => {
	switch (event.type) {
		case 'heard':
			return { ...state, heardAt: event.text.trim() ? now : null };
		case 'reply_due':
			return { ...state, replyUntil: now + REPLY_WAIT_MS };
		case 'delivered':
			return { ...state, replyUntil: Math.min(state.replyUntil, now + DELIVERED_WAIT_MS) };
		case 'audio':
			return { ...state, speakingIndex: event.index, replyUntil: 0 };
		case 'message_end':
			return { ...state, speakingIndex: null, playingUntil: now + PLAYBACK_TAIL_MS };
		case 'message_cancel':
			return { ...state, speakingIndex: null, playingUntil: 0 };
		case 'played':
			// A "done" for an older message while a newer one streams changes nothing
			return event.done && state.speakingIndex === null ? { ...state, playingUntil: 0 } : state;
	}
};

export const isQuiet = (state: QuietState, now: number): boolean =>
	!(state.heardAt !== null && now - state.heardAt < HEARING_STALE_MS) &&
	state.speakingIndex === null &&
	now >= state.playingUntil &&
	now >= state.replyUntil;
