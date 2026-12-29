import type {
	ActionSpec,
	Announcement,
	Args,
	Manifest,
	ReportedPane,
	TurnSource,
} from '../../shared/os-protocol.js';
import type { Candidate } from '../rules/candidates.js';

/** Everything that can change a workspace. Each one runs alone, after the ones before it. */
export type SessionCommand =
	/** A (re)connected browser announced its tools */
	| { type: 'hello'; manifest: Manifest }
	/** A click on a pane's action, named by the result it was shown on */
	| {
			type: 'click';
			paneId: string;
			resultId: string;
			actionId: string;
			args?: Args;
			/** Clicked outside the pane: what is in the centre now may offer it instead */
			isOnAnyCard?: boolean;
			turnId: string;
	  }
	| {
			type: 'confirm';
			answer: 'yes' | 'no';
			pendingId: string;
			turnId: string | null;
			source: TurnSource;
	  }
	/** An action voice picked: the one path for anything Jev chose */
	| {
			type: 'execute';
			action: ActionSpec;
			paneId: string | null;
			resultId: string | null;
			args: Args;
			turnId: string | null;
			source: TurnSource;
			/** Words said with the request that picked a dictated action: the dictation starts with them */
			dictated?: string;
	  }
	/** Words said to what a pane shows, for its direct action */
	| {
			type: 'message';
			action: ActionSpec;
			paneId: string;
			text: string;
			turnId: string;
			/** What comes next was made for the results on screen now: they are not loaded again */
			keepsScreen?: boolean;
	  }
	/**
	 * Something said or typed while a dictation runs: a piece of its text, or one of its commands. With `open`,
	 * the words start with a field's start word and open it first, the rest being its first text. `pauses`: the
	 * word counts after which the person paused, so a send word said last after one sends
	 */
	| {
			type: 'dictate';
			text: string;
			turnId: string | null;
			source: TurnSource;
			open?: boolean;
			pauses?: number[];
	  }
	/** The dictation's own buttons and text box */
	| {
			type: 'dictation';
			op: 'send' | 'cancel' | 'set';
			text?: string | undefined;
			turnId: string | null;
	  }
	| { type: 'focus'; groupId: string; turnId: string | null }
	| { type: 'close'; paneId: string; turnId: string | null }
	| { type: 'back'; turnId: string | null }
	| { type: 'close_all'; turnId: string | null }
	/** `historyDepth`: a toast's Undo only applies while its step is still the latest */
	| { type: 'undo'; turnId: string | null; historyDepth?: number | undefined }
	/** The toast's Open button */
	| { type: 'open_announced'; announcementId: string; turnId: string }
	/** Panes that fetched for themselves, described again by the browser: no tool runs */
	| { type: 'report'; panes: ReportedPane[] }
	/**
	 * News nobody asked for. `take` picks it when its turn in the queue comes (null: nothing to show now);
	 * `shown` runs right after, before anything else can change the screen.
	 */
	| {
			type: 'show_announcement';
			take: () => Announcement | null;
			shown?: (announcement: Announcement) => void;
	  };

interface CommandTurn {
	source: TurnSource;
	turnId: string;
}

/** The workspace command a chosen candidate means, or null for the ones the observer answers itself. */
export const commandOf = (
	candidate: Candidate,
	args: Args,
	{ source, turnId }: CommandTurn,
	dictated?: string,
): SessionCommand | null => {
	switch (candidate.kind) {
		case 'action':
			return {
				type: 'execute',
				action: candidate.action,
				paneId: candidate.paneId,
				resultId: candidate.resultId,
				args,
				turnId,
				source,
				...(dictated === undefined ? {} : { dictated }),
			};
		case 'confirm':
			return {
				type: 'confirm',
				answer: candidate.answer,
				pendingId: candidate.pendingId,
				turnId,
				source,
			};
		case 'focus':
			return { type: 'focus', groupId: candidate.groupId, turnId };
		case 'builtin':
			switch (candidate.builtin) {
				case 'close':
					return { type: 'close', paneId: candidate.paneId ?? '', turnId };
				case 'undo':
					return { type: 'undo', turnId };
				case 'back':
					return { type: 'back', turnId };
				case 'close_all':
					return { type: 'close_all', turnId };
				case 'debug_note':
					return null;
			}

			return null;
		case 'meta':
		case 'offer':
			return null;
	}
};
