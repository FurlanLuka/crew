// Early turns: the workspace decides on the words being heard once they settle, before the voice service
// decides the person is done. A decision only acts early when it is safe on words that may still change: an
// action that shows a view, which the full request replaces if more was said. Any other is kept, and acts the
// moment the final words match.
import { type ToolKind, unboundVerbatimOf } from '../../shared/os-protocol.js';
import type { Candidate } from '../rules/candidates.js';
import { commandOf } from '../rules/exact.js';
import { wordsOf } from '../session/dictation.js';

/** How long the words must hold still before an early turn starts */
export const SETTLE_MS = 250;

/** How sure Jev must be for a decision to act on words that are not final yet */
const ACT_EARLY_MIN = 0.85;

/** `keep`: held until the final words match, then run without deciding again */
export type EarlyVerdict = 'act_now' | 'keep';

/** What the relay and the session know when the words settle; the first one that holds stops the early turn. */
export interface EarlyBlockers {
	not_settled: boolean;
	/** An early turn already ran on this utterance */
	already_tried: boolean;
	/** These are the words the voice service already finished hearing */
	finished_words: boolean;
	dictating: boolean;
	opens_dictation: boolean;
	/** A confirmation waits for its answer */
	pending: boolean;
	/** A question, an offer or held words stand: an early turn would consume them */
	ask_standing: boolean;
	/** Any turn, typed and clicked ones included */
	turn_in_flight: boolean;
	muted: boolean;
}

export type EarlyBlocker = keyof EarlyBlockers;

const BLOCKER_ORDER: readonly EarlyBlocker[] = [
	'not_settled',
	'already_tried',
	'finished_words',
	'dictating',
	'opens_dictation',
	'pending',
	'ask_standing',
	'turn_in_flight',
	'muted',
];

/** Why no early turn may start now; null when one may. */
export const earlyBlockerOf = (blockers: EarlyBlockers): EarlyBlocker | null =>
	BLOCKER_ORDER.find((name) => blockers[name]) ?? null;

/** The recognizer puts the stop when it thinks the thought is complete. */
export const endsLikeASentence = (text: string): boolean => /[.?!]\s*$/.test(text);

interface VerdictParams {
	candidate: Candidate;
	/** Its target's, when it is an action */
	kind: ToolKind | null;
	confidence: number;
}

export const verdictOf = ({ candidate, kind, confidence }: VerdictParams): EarlyVerdict => {
	if (candidate.kind !== 'action') {
		return 'keep';
	}

	const { action } = candidate;
	const showsOnly =
		kind === 'view' &&
		action.confirm === undefined &&
		!action.destructive &&
		!unboundVerbatimOf(action).length;

	return showsOnly && confidence >= ACT_EARLY_MIN ? 'act_now' : 'keep';
};

const plain = (text: string): string =>
	wordsOf(text)
		.map(({ word }) => word)
		.join(' ');

/** The same request, word for word: case and punctuation aside. */
export const isSameRequest = (a: string, b: string): boolean =>
	plain(a) !== '' && plain(a) === plain(b);

/** The words heard so far could be that request, whole or its first words; "okay" and the like aside. */
export const isStartOfRequest = (heard: string, request: string): boolean => {
	const command = commandOf(heard);

	return command !== '' && `${commandOf(request)} `.startsWith(`${command} `);
};
