import type { MutationResult, ToolErrorCode } from '../../shared/os-protocol.js';
import type { Pending } from '../rules/state.js';
import type { RunToolOutcome } from './browser-link.js';

/** The request may have reached the API anyway: a write that ended like this is never retried or called failed. */
export const isUncertainWrite = (code: ToolErrorCode): boolean =>
	code === 'TIMEOUT' || code === 'LINK_CLOSED';

export type MutationVerdict =
	| { kind: 'uncertain' }
	| { kind: 'failed'; code: ToolErrorCode }
	| { kind: 'wrong_kind' }
	| { kind: 'conflict'; speech: string }
	| { kind: 'invalid'; speech: string; errors: Record<string, string> }
	| { kind: 'done'; result: Extract<MutationResult, { status: 'done' }> };

/** What a mutation's tool run means for the workspace. */
export const mutationVerdictOf = (out: RunToolOutcome): MutationVerdict => {
	if (!out.ok) {
		return isUncertainWrite(out.code) ? { kind: 'uncertain' } : { kind: 'failed', code: out.code };
	}

	if (out.result.kind !== 'mutation') {
		return { kind: 'wrong_kind' };
	}

	const result = out.result.result;

	if (result.status === 'conflict') {
		return { kind: 'conflict', speech: result.speech };
	}

	if (result.status === 'invalid') {
		return { kind: 'invalid', speech: result.speech, errors: result.errors };
	}

	return { kind: 'done', result };
};

export type UndoVerdict =
	/** It may have landed: never sent again */
	| { kind: 'uncertain' }
	/** A passing failure (5xx, out of time): the step stays so undo can be retried */
	| { kind: 'retry' }
	/** The API said no, or can't run it: stop offering an undo that will keep failing */
	| { kind: 'refused' }
	| { kind: 'done' };

/** What an undo's tool run means. Checked in this order: uncertain, then retry, then refused. */
export const undoVerdictOf = (out: RunToolOutcome): UndoVerdict => {
	if (!out.ok && isUncertainWrite(out.code)) {
		return { kind: 'uncertain' };
	}

	if (!out.ok && (out.code === 'LOAD_FAILED' || out.code === 'DEADLINE_PASSED')) {
		return { kind: 'retry' };
	}

	if (!out.ok || out.result.kind !== 'mutation' || out.result.result.status !== 'done') {
		return { kind: 'refused' };
	}

	return { kind: 'done' };
};

/** "Disable Kofi" → "disable Kofi", for the middle of a sentence. */
export const midSentence = (label: string): string =>
	label.charAt(0).toLowerCase() + label.slice(1);

/** A confirmation dropped by something else is said out loud, never silently: "Okay, I won't disable Kofi. " */
export const droppedPrefixOf = (dropped: Pending | null): string =>
	dropped ? `Okay, I won't ${midSentence(dropped.action.label)}. ` : '';
