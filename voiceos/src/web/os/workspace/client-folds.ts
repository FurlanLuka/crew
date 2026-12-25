import {
	type AnnouncePriority,
	CLOSE_CODE,
	type ServerMessage,
	type TurnPhase,
	type TurnSource,
} from '../../../shared/os-protocol.js';

export interface TurnCaption {
	phase: TurnPhase;
	heard: string;
	reply: string;
	via: TurnSource;
	call: string;
}

export interface Toast {
	id: string;
	text: string;
	undoable: boolean;
	/** The history depth when it was shown: its Undo only applies while nothing newer was recorded */
	historyDepth: number;
	/** Set for news nobody asked for: it can carry a button that opens what it is about */
	announce?: { announcementId: string; priority: AnnouncePriority; openLabel: string | null };
}

type ToastMessage = Extract<ServerMessage, { type: 'toast' }>;
type AnnounceMessage = Extract<ServerMessage, { type: 'announce' }>;
type TurnMessage = Extract<ServerMessage, { type: 'turn' }>;

export const IDLE_TURN: TurnCaption = {
	phase: 'idle',
	heard: '',
	reply: '',
	via: 'typed',
	call: '',
};

const BACKOFF_BASE_MS = 300;
const BACKOFF_MAX_MS = 5000;

/** Reconnect and session-create delay: doubles per attempt, capped so a restart is picked up within seconds. */
export const backoffMs = (attempt: number): number =>
	Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);

const NOT_AVAILABLE = 'Voice OS is not available.';
const SESSION_ENDED = 'This session has ended.';

/** What the answer to a session create means: a final no carries the sentence the person is shown. */
export type CreateOutcome =
	| { kind: 'created'; sessionId: string }
	| { kind: 'refused'; message: string }
	| { kind: 'retry' };

const messageOf = (body: unknown): string | null => {
	const message = (body as { error?: { message?: unknown } } | null)?.error?.message;

	return typeof message === 'string' && message ? message : null;
};

/** 401 and 403 are the server's final word (signed out, a key missing); anything else may pass, so it is retried. */
export const createOutcomeOf = (status: number, body: unknown): CreateOutcome => {
	if (status === 401 || status === 403) {
		return { kind: 'refused', message: messageOf(body) ?? NOT_AVAILABLE };
	}

	const sessionId = (body as { sessionId?: unknown } | null)?.sessionId;

	return status >= 200 && status < 300 && typeof sessionId === 'string' && sessionId
		? { kind: 'created', sessionId }
		: { kind: 'retry' };
};

export type CloseOutcome = 'replaced' | 'outdated' | 'ended' | 'reconnect';

/** Why the socket closed: only a plain drop is reconnected. The codes are the protocol's `CLOSE_CODE`. */
export const closeOutcomeOf = (code: number): CloseOutcome =>
	(
		({
			[CLOSE_CODE.REPLACED]: 'replaced',
			[CLOSE_CODE.OUTDATED]: 'outdated',
			[CLOSE_CODE.ENDED]: 'ended',
		}) as Record<number, CloseOutcome>
	)[code] ?? 'reconnect';

export const endedNoticeOf = (reason: string | undefined): string => reason || SESSION_ENDED;

/** A newer step was recorded: an older toast's Undo would undo something else, so it goes. */
export const toastsOnState = (toasts: Toast[], historyDepth: number): Toast[] => {
	const kept = toasts.filter((t) => !t.undoable || t.historyDepth === historyDepth);

	return kept.length === toasts.length ? toasts : kept;
};

export const withToast = (toasts: Toast[], message: ToastMessage): Toast[] => [
	...toasts,
	{
		id: message.id,
		text: message.text,
		undoable: message.undoable,
		historyDepth: message.historyDepth,
	},
];

export const withoutToast = (toasts: Toast[], id: string): Toast[] =>
	toasts.some((t) => t.id === id) ? toasts.filter((t) => t.id !== id) : toasts;

/** Its own namespace: a producer's id never collides with a server toast's. */
export const announceToastId = (announcementId: string): string => `announce:${announcementId}`;

/** Only the latest news can be opened: an older toast's Open would mean something else now. */
export const withAnnouncement = (toasts: Toast[], message: AnnounceMessage): Toast[] => {
	const id = announceToastId(message.id);

	return [
		...toasts
			.filter((t) => t.id !== id)
			.map((t) => (t.announce ? { ...t, announce: { ...t.announce, openLabel: null } } : t)),
		{
			id,
			text: message.text,
			undoable: false,
			historyDepth: 0,
			announce: {
				announcementId: message.id,
				priority: message.priority,
				openLabel: message.openLabel,
			},
		},
	];
};

/** A turn update without words keeps what was heard: "thinking" must not blank the caption. */
export const turnCaptionOf = (previous: TurnCaption, turn: TurnMessage): TurnCaption => ({
	phase: turn.phase,
	heard: turn.heard || previous.heard,
	reply: turn.reply,
	via: turn.via,
	call: turn.call,
});
