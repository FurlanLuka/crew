// The dictation a session holds: which field on screen it fills, and when it ends or comes back.
import { createLogger } from '../../log.js';
import {
	type ActionSpec,
	type Capture,
	dictatedParamOf,
	dictationOf,
	type DictationWords,
} from '../../shared/os-protocol.js';
import type { Pane } from '../rules/state.js';
import { centreOf, findPane, setActive } from '../rules/workspace-rules.js';
import type { SessionCore } from './core.js';
import { afterStartWord, type Dictation, isSendCommand, textOf } from './dictation.js';
import { SPOKEN } from './outcome.js';

const log = createLogger('os');

interface DictatedField {
	pane: Pane;
	action: ActionSpec;
	field: string;
	words: DictationWords;
}

/** Every dictated field on screen, the active pane's first. */
const dictatedFieldsOf = ({ workspace }: SessionCore): DictatedField[] => {
	const centre = centreOf(workspace);
	const isActive = (pane: Pane): boolean => pane.id === workspace.active;

	return [...centre.filter(isActive), ...centre.filter((p) => !isActive(p))].flatMap((pane) =>
		pane.result.actions.flatMap((action) => {
			const dictated = dictationOf(action);

			return dictated ? [{ pane, action, ...dictated }] : [];
		}),
	);
};

/** The start word of the first dictated field on screen */
export const startWordOf = (core: SessionCore): string | null =>
	dictatedFieldsOf(core)[0]?.words.start ?? null;

/**
 * A send said alone while no dictation is open, and some field on screen has that word: meant for a
 * dictation that is not there, so it is no request either. "Cancel" and "undo that" always are requests: they
 * answer a confirmation and take back the last step.
 */
export const isStraySend = (core: SessionCore, heard: string): boolean =>
	!core.dictation && dictatedFieldsOf(core).some(({ words }) => isSendCommand(heard, words));

export interface OpenedDictation {
	dictation: Dictation;
	/** The words after its start word */
	rest: string;
	/** How many words the start word took */
	taken: number;
}

/**
 * The dictation these words open: none is open, nothing waits for a yes, and the utterance starts with the
 * start word of a dictated field on screen.
 */
export const dictationOpenedBy = (core: SessionCore, heard: string): OpenedDictation | null => {
	if (core.dictation || core.workspace.pending) {
		return null;
	}

	for (const { pane, action, field, words } of dictatedFieldsOf(core)) {
		const after = afterStartWord(heard, words.start);

		if (after) {
			return {
				dictation: { paneId: pane.id, actionId: action.id, field, pieces: [], words },
				...after,
			};
		}
	}

	return null;
};

/** The action a dictation fills, as its pane offers it now; null once the pane no longer does. */
export const dictatedActionOf = (
	{ workspace }: SessionCore,
	dictation: Dictation,
): ActionSpec | null => {
	const pane = centreOf(workspace).find((p) => p.id === dictation.paneId);
	const action = pane?.result.actions.find((a) => a.id === dictation.actionId);

	return action && dictatedParamOf(action) === dictation.field ? action : null;
};

/** The dictation as the view shows it; null when there is none or its pane no longer offers it. */
export const captureOf = (core: SessionCore): Capture | null => {
	const { dictation } = core;
	const action = dictation && dictatedActionOf(core, dictation);

	return dictation && action
		? {
				paneId: dictation.paneId,
				actionId: dictation.actionId,
				field: dictation.field,
				label: action.label,
				text: textOf(dictation),
				words: dictation.words,
			}
		: null;
};

/** The pane being dictated into becomes the one in use: another one becoming active ends the dictation. */
export const openDictation = (core: SessionCore, dictation: Dictation): void => {
	core.dictation = dictation;
	core.workspace = setActive(core.workspace, dictation.paneId);
};

/**
 * A dictation belongs to one pane's field. It ends, text and all, when that pane is closed, parked, stops
 * offering the action, or another pane becomes the active one: speech must never land somewhere unseen.
 * A reload of the same pane keeps it.
 */
export const dropStaleDictation = (core: SessionCore): void => {
	const { dictation } = core;
	const { active } = core.workspace;

	if (
		!dictation ||
		(dictatedActionOf(core, dictation) && (active === null || active === dictation.paneId))
	) {
		return;
	}

	core.dictation = null;
	log.info('dictation ended: its pane changed', { paneId: dictation.paneId });

	if (dictation.pieces.length) {
		core.toast(SPOKEN.dictationEnded);
	}
};

const isStillOffered = (core: SessionCore, dictation: Dictation): boolean =>
	!core.dictation && dictatedActionOf(core, dictation) !== null;

/**
 * A send that waited for a yes and did not get one: the dictation comes back with its words. Never while any
 * confirmation waits, so its yes cannot land in the field.
 */
export const restoreHeldSend = (core: SessionCore): void => {
	if (!core.heldSend || core.workspace.pending) {
		return;
	}

	const { dictation } = core.heldSend;

	core.heldSend = null;

	if (isStillOffered(core, dictation)) {
		log.info('dictation back: its send was not confirmed', { paneId: dictation.paneId });
		openDictation(core, dictation);
	}
};

/** The held send's confirmation was answered yes: the dictation goes with the run. */
export const takeHeldSend = (core: SessionCore, pendingId: string): Dictation | null => {
	if (core.heldSend?.pendingId !== pendingId) {
		return null;
	}

	const { dictation } = core.heldSend;

	core.heldSend = null;

	return dictation;
};

/** A send was refused: the words are still the person's, so the field keeps them for another try. */
export const restoreRefusedSend = (
	core: SessionCore,
	dictation: Dictation,
	turnId: string | null,
): void => {
	if (isStillOffered(core, dictation)) {
		openDictation(core, dictation);
		core.push(turnId);
	}
};

export const isOfferedOnScreen = (
	{ workspace }: SessionCore,
	{ paneId, resultId, actionId }: { paneId: string; resultId: string | null; actionId: string },
): boolean => {
	const pane = findPane(workspace, paneId);

	return Boolean(
		pane &&
			(resultId === null || pane.resultId === resultId) &&
			centreOf(workspace).includes(pane) &&
			pane.result.actions.some((a) => a.id === actionId),
	);
};
