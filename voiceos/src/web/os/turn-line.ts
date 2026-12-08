// What the line above the message box says of the turn, pure: the words still being heard, the words
// heard while they are thought over, or what was heard and the reply. A dictation shows its own words
// in the box, so the line keeps out of its way.
import type { TurnCaption } from '@furlanluka/gen-ui-react/session-client';

export type TurnLine =
	| { kind: 'listening'; heard: string }
	| { kind: 'thinking'; via: TurnCaption['via']; heard: string }
	| { kind: 'answered'; via: TurnCaption['via']; heard: string; reply: string };

interface TurnLineParams {
	turn: TurnCaption;
	// The words of the last utterance taken: the session server says them again as still being heard
	// (and a listening turn without words keeps them), so they are not new words.
	taken: string;
	isDictating: boolean;
}

export const turnLineOf = ({ turn, taken, isDictating }: TurnLineParams): TurnLine | null => {
	if (isDictating) {
		return null;
	}

	const heard = turn.heard.trim();

	if (turn.phase === 'listening') {
		return heard && heard !== taken ? { kind: 'listening', heard } : null;
	}

	// A click says nothing of its own here (its card shows what came of it), unless it was refused:
	// then its call names why.
	if (turn.via === 'click' && !turn.call) {
		return null;
	}

	const shownHeard = turn.via === 'click' ? '' : heard;

	if (turn.phase === 'thinking') {
		return { kind: 'thinking', via: turn.via, heard: shownHeard };
	}

	return turn.reply
		? { kind: 'answered', via: turn.via, heard: shownHeard, reply: turn.reply }
		: null;
};

// The words taken, as turns come: a turn past listening took its words; while listening, other words
// heard start a new utterance, so the same words said again after them show.
export const takenOf = (taken: string, turn: TurnCaption): string => {
	const heard = turn.heard.trim();

	if (turn.phase !== 'listening') {
		return heard;
	}

	return heard && heard !== taken ? '' : taken;
};
