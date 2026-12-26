import type { AskReason } from '../rules/decide.js';
import { MAX_DICTATION_CHARS, toolErrorCodeSchema } from '../../shared/os-protocol.js';
import { z } from 'zod';
import type { ProviderKeyError } from '../providers/provider-key.js';

/** Why something did not happen. Tool error codes pass through as they are. */
export const outcomeCodeSchema = z.enum([
	...toolErrorCodeSchema.options,
	'WRONG_KIND',
	'UNKNOWN_RESULT',
	'CONFLICT',
	'INVALID',
	'STALE_ACTION',
	'STALE_CONFIRM',
	'NOTHING_PENDING',
	'NOT_OPEN',
	'NOTHING_TO_GO_BACK',
	'STALE_UNDO',
	'NOTHING_TO_UNDO',
	'IRREVERSIBLE',
	'UNDO_FAILED',
	'JEV_FAILED',
	/** A provider has no key, or refuses the one it has */
	'KEY_REFUSED',
	'TURN_FAILED',
	'UNSUPPORTED',
	/** The voice relay's own: the turn is still running when Omnio needs an answer */
	'STILL_RUNNING',
]);
export type OutcomeCode = z.infer<typeof outcomeCodeSchema>;

/** What a turn or a click did, as Omnio and the page's caption need it: explicit, never vague. */
export type Outcome =
	/** `isShown`: the screen says it all, so nothing is said aloud; `speech` is for the caption of a typed one */
	| { status: 'done'; speech: string; isShown?: true }
	/** Nothing has happened yet: `ask` is the question the person must say yes to */
	| { status: 'needs_confirmation'; ask: string; speech: string }
	/** Jev couldn't tell what was meant: `ask` is the one question that settles it */
	| { status: 'ask'; code: AskReason; ask: string; speech: string }
	| { status: 'refused'; code: OutcomeCode; speech: string }
	/**
	 * A newer turn took over before this one reached the workspace: nothing ran, and nothing is said.
	 * `awaitsWords`: the person's final words are still coming, and are the ones to run it
	 */
	| { status: 'superseded'; speech: ''; awaitsWords?: true }
	/** The words went into a dictation: nothing ran, and nothing is said back */
	| { status: 'captured'; speech: '' }
	/** The words went to what the pane shows, as they were said: nothing is said back, its answer comes as news */
	| { status: 'delivered'; speech: '' };

export const done = (speech: string): Outcome => ({ status: 'done', speech });

/** Done, and seen to be: asked aloud, it is answered by the screen alone. */
export const shown = (outcome: Outcome): Outcome =>
	outcome.status === 'done' ? { ...outcome, isShown: true } : outcome;

export const isShown = (outcome: Outcome): boolean =>
	outcome.status === 'done' && outcome.isShown === true;

export type Refused = Extract<Outcome, { status: 'refused' }>;

export const refused = (code: OutcomeCode, speech: string): Refused => ({
	status: 'refused',
	code,
	speech,
});

export const needsConfirmation = (ask: string): Outcome => ({
	status: 'needs_confirmation',
	ask,
	speech: ask,
});

export const askToSettle = (code: AskReason, question: string): Outcome => ({
	status: 'ask',
	code,
	ask: question,
	speech: question,
});

export const SUPERSEDED: Outcome = { status: 'superseded', speech: '' };

export const AWAITS_WORDS: Outcome = { status: 'superseded', speech: '', awaitsWords: true };

export const CAPTURED: Outcome = { status: 'captured', speech: '' };

export const DELIVERED: Outcome = { status: 'delivered', speech: '' };

/** The person's words went somewhere as text: they were no request, and no reply ends the caption */
export const isTaken = (outcome: Outcome): boolean =>
	outcome.status === 'captured' || outcome.status === 'delivered';

/** Nothing is said for it: words taken as text, or a turn a newer one took over */
export const isUnspoken = (outcome: Outcome): boolean =>
	outcome.status === 'superseded' || isTaken(outcome);

/** What Omnio says next about it is not to be heard: the session answers, or the screen has */
export const quietensReply = (outcome: Outcome): boolean =>
	outcome.status === 'delivered' || isShown(outcome);

/** No reply is spoken: nothing to say, or the screen says it */
export const isSilent = (outcome: Outcome): boolean => isUnspoken(outcome) || isShown(outcome);

export const isDone = (outcome: Outcome): boolean => outcome.status === 'done';

/** The code the page's caption and the logs show; null when it simply worked or waits for a yes. */
export const codeOf = (
	outcome: Outcome,
): OutcomeCode | AskReason | 'SUPERSEDED' | 'DICTATING' | 'DELIVERED' | null => {
	switch (outcome.status) {
		case 'refused':
		case 'ask':
			return outcome.code;
		case 'superseded':
			return 'SUPERSEDED';
		case 'captured':
			return 'DICTATING';
		case 'delivered':
			return 'DELIVERED';
		default:
			return null;
	}
};

/** Something said before the outcome's own words: "Okay, I won't disable Kofi. Here are the admins." */
export const withPrefix = (prefix: string, outcome: Outcome): Outcome =>
	prefix &&
	outcome.status !== 'superseded' &&
	outcome.status !== 'captured' &&
	outcome.status !== 'delivered'
		? { ...outcome, speech: `${prefix}${outcome.speech}` }
		: outcome;

/** Omnio's `workspace` tool result, minus the screen: the shape its instructions describe. */
export interface OmnioResult {
	done: boolean;
	speech: string;
	reason?: string;
	ask?: string;
	needs_confirmation?: true;
}

export const toOmnioResult = (outcome: Outcome): OmnioResult => {
	switch (outcome.status) {
		case 'done':
			return outcome.isShown
				? { done: true, speech: '', reason: 'SHOWN' }
				: { done: true, speech: outcome.speech };
		case 'needs_confirmation':
			return { done: false, speech: outcome.speech, ask: outcome.ask, needs_confirmation: true };
		case 'ask':
			return { done: false, speech: outcome.speech, reason: outcome.code, ask: outcome.ask };
		case 'refused':
			return { done: false, speech: outcome.speech, reason: outcome.code };
		case 'superseded':
			return { done: false, speech: '', reason: 'SUPERSEDED' };
		case 'captured':
			return { done: false, speech: '', reason: 'DICTATING' };
		case 'delivered':
			return { done: true, speech: '', reason: 'DELIVERED' };
	}
};

/** Every sentence the workspace says on its own, in one place. */
export const SPOKEN = {
	staleScreen: 'The screen changed while I was on that. Say it again?',
	staleClick: 'That changed before your click landed.',
	staleNews: 'That news is no longer current.',
	unavailable: "That isn't available here.",
	notLoaded: "That didn't load. Nothing changed.",
	notWorked: "That didn't work. Nothing changed.",
	unsureWrite: "I'm not sure that went through. I've refreshed it so you can check.",
	unsureUndo: "I'm not sure that undo went through. I've refreshed it so you can check.",
	notRefreshed: (speech: string, titles: string[]) =>
		`${speech} ${titles.join(', ')} couldn't refresh.`,
	nothingPending: 'There is nothing waiting for a yes.',
	ownWords: 'What should it say?',
	dictating: 'Go ahead.',
	dictationEmpty: 'There is nothing to send yet.',
	dictationFull: `That didn't fit: a message holds ${MAX_DICTATION_CHARS.toLocaleString('en')} characters. Send it, or shorten it first.`,
	voiceTooOften: 'Voice was turned on too many times in a row. Try again in a moment.',
	dictationCancelled: 'Cancelled.',
	notListening: 'Okay, not listening. Say "listen" when you want me.',
	listening: "I'm listening.",
	notSent: "That wasn't sent: the screen changed.",
	/** Still on screen, but something opened on it since: an ask the words would have answered */
	notTaken: "That wasn't sent: it waits on an answer first.",
	/** After why a message did not go: its words are in the pane's box, for a click or another try */
	keptInBox: (reason: string) => `${reason} Your words are in the box.`,
	/** The same, its pane no longer on screen */
	keptAside: (reason: string) => `${reason} Your words are kept in the box they were for.`,
	dictationEnded: 'Dictation ended: the pane it was for changed.',
	/** A long utterance that matched no request: how to write it down instead, when a field takes dictation */
	longMessage: (startWord: string | null) =>
		startWord
			? `That sounded like a message, not a request. To write it down, say "${startWord}" first.`
			: 'That sounded like a message, not a request I can run.',
	/** A short yes or no right after another pane's news asked something */
	replyElsewhere:
		'Was that your answer to the news just now? Say yes to open it, or no to send it here.',
	offerDeclined: 'Okay. What would you like instead?',
	anotherPending: (question: string) => `Another confirmation is waiting: ${question}`,
	nothingChanged: 'Okay, nothing changed.',
	notOpen: "That isn't open.",
	nothingOpen: 'Nothing is open.',
	closed: 'Closed.',
	backTo: (spokenTitle: string) => `Back to ${spokenTitle}.`,
	nothingBehind: (here: string | undefined) =>
		here ? `You're on ${here}; there's nothing behind it.` : "There's nothing to go back to.",
	cleared: 'Cleared. Say undo to bring it all back.',
	staleUndo: 'Something newer happened since. Say undo again if you meant that.',
	nothingToUndo: 'Nothing to undo.',
	irreversible: (step: string) => `I can't undo that: ${step} can't be reversed.`,
	undoRetry: "I couldn't undo that just now. Nothing was reverted; try again.",
	undoRefused: "I couldn't undo that; it changed since. Nothing was reverted.",
	undone: 'Undone.',
	noted: 'Noted.',
	notWorkedOut: "I couldn't work that out just now.",
	keyProblem: ({ provider, problem }: Pick<ProviderKeyError, 'provider' | 'problem'>) =>
		problem === 'missing'
			? `The ${provider} key isn't set. Add it in Settings, under Voice.`
			: `${provider} didn't accept its key. Check it in Settings, under Voice.`,
	needsKeys: 'Asking for things needs the voice keys. Add them in Settings, under Voice.',
	// The mic's field never opened, or a key went missing under a page that still shows the talk button.
	voiceNotStarted: "Voice didn't start. Try again, or check the voice keys in Settings.",
	unsupported: "The workspace can't do that.",
	stillRunning: 'Still working on it; the screen will update.',
} as const;
