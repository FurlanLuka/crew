// Talking to a pane: while one on screen takes speech directly, words that are no other request are for it.
import { type ActionSpec, directParamOf } from '../../shared/os-protocol.js';
import type { Candidate } from './candidates.js';
import { type ChoiceAnswer, rankedOf, sharesGroup } from './decide.js';
import type { Pane, WorkspaceState } from './state.js';
import { activeFirst } from './workspace-rules.js';

export type DirectTarget = Extract<Candidate, { kind: 'action' }> & { paneId: string };

/** The pane speech goes to and its action: the active one first; none while a confirmation waits. */
export const directPaneOf = (state: WorkspaceState): { pane: Pane; action: ActionSpec } | null => {
	if (state.pending) {
		return null;
	}

	for (const pane of activeFirst(state)) {
		const action = pane.result.actions.find((each) => directParamOf(each) !== null);

		if (action) {
			return { pane, action };
		}
	}

	return null;
};

export const directTargetOf = (
	candidates: Candidate[],
	state: WorkspaceState,
): DirectTarget | null => {
	const found = directPaneOf(state);

	return (
		candidates.find(
			(c): c is DirectTarget =>
				c.kind === 'action' && c.paneId === found?.pane.id && c.action.id === found.action.id,
		) ?? null
	);
};

interface IsDirectWordsParams {
	action: ChoiceAnswer;
	candidates: Candidate[];
	target: DirectTarget;
	confMin: number;
	/** Too many words for a request nobody is sure of */
	isLong: boolean;
}

/**
 * Whether the words are for the pane rather than about the workspace. A sure request or a sure question about
 * the screen is not; in doubt they are, unless the doubt is only about which of two requests was meant.
 */
export const isDirectWords = ({
	action,
	candidates,
	target,
	confMin,
	isLong,
}: IsDirectWordsParams): boolean => {
	const [top, second] = rankedOf(action, candidates);

	if (!top) {
		return true;
	}

	const isForPane = (c: Candidate): boolean =>
		c.key === target.key || (c.kind === 'meta' && c.meta !== 'answer_from_screen');

	if (isForPane(top)) {
		return true;
	}

	if (action.confidence >= confMin) {
		return false;
	}

	// Two names for one request: it runs, however long the sentence. Opening a card against going back to it
	// is not enough: a long message to a session often names another
	if (second && sharesGroup(top, second)) {
		return false;
	}

	return isLong || top.kind === 'meta' || !second || second.kind === 'meta' || isForPane(second);
};

export const plainOf = (text: string): string =>
	text
		.toLowerCase()
		.replace(/’/g, "'")
		.replace(/[^\p{L}\p{N}']+/gu, ' ')
		.trim();

export const SOUNDS = new Set([
	'uh',
	'um',
	'uhm',
	'er',
	'erm',
	'ah',
	'oh',
	'hm',
	'hmm',
	'mm',
	'mhm',
]);

/** Nothing but sounds: no message, and no request either. */
export const isOnlySounds = (text: string): boolean =>
	plainOf(text)
		.split(' ')
		.every((word) => !word || SOUNDS.has(word));

const OPENER =
	/^(?:please )?(?:(?:send|write|type|start|new|dictate)(?: (?:a|the|new|it|this|them|him|her|session)){0,2} message|dictate)(?: (?:to|for) (?:it|them|him|her|(?:this|the) session))?(?: please)?$/;

/** Asks to write a message and says none of it: the box opens instead of these words being sent. */
export const isMessageOpener = (text: string): boolean => OPENER.test(plainOf(text));

const REPLY =
	/^(?:(?:yes|yeah|yep|yup|no|nope|sure|ok|okay|approved?|wait|don't|go ahead|go for it|do it|push it)\b|(?:go|push|do)(?: (?:on|them|that|so|now|please))*$)/;
const MAX_REPLY_WORDS = 6;

/** The words, sounds before them aside. */
const saidOf = (text: string): string => {
	const words = plainOf(text).split(' ');
	const start = words.findIndex((word) => !SOUNDS.has(word));

	return start < 0 ? '' : words.slice(start).join(' ');
};

/** A short yes or no: right after news that asks something, it answers the news. */
export const isShortReply = (text: string): boolean => {
	const said = saidOf(text);

	return said.split(' ').length <= MAX_REPLY_WORDS && REPLY.test(said);
};

/** "No", or "no, send it here": the words asked about were for the pane on screen. */
export const isSendHere = (text: string): boolean =>
	/^(?:no|nope|nah)(?: (?:just )?(?:send|say) (?:it|that|them))?(?: (?:to )?(?:here|this one))?(?: please)?$/.test(
		saidOf(text),
	);
