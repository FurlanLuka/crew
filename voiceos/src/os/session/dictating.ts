// A dictation's turns: words taken into the field, and its send, cancel and undo.
import { createLogger } from '../../log.js';
import type { TurnSource } from '../../shared/os-protocol.js';
import { findPane } from '../rules/workspace-rules.js';
import type { SessionCommand } from './command.js';
import type { SessionCore } from './core.js';
import { dictationStep, isTooMuch, piecesOf, textOf } from './dictation.js';
import {
	dictatedActionOf,
	dictationOpenedBy,
	openDictation,
	restoreRefusedSend,
} from './dictation-state.js';
import { execute } from './execute.js';
import { CAPTURED, done, type Outcome, SPOKEN } from './outcome.js';

const log = createLogger('os');

const cancelDictation = (core: SessionCore, turnId: string | null): Outcome => {
	core.dictation = null;
	log.info('dictation cancelled', { turnId });
	core.push(turnId);

	return done(SPOKEN.dictationCancelled);
};

/** Runs the action with the dictated text, the way a request that carried those words would have. */
const sendDictation = async (
	core: SessionCore,
	turnId: string | null,
	source: TurnSource,
): Promise<Outcome> => {
	const { dictation } = core;
	const action = dictation && dictatedActionOf(core, dictation);
	const pane = dictation && findPane(core.workspace, dictation.paneId);

	if (!dictation || !action || !pane) {
		return done('');
	}

	const text = textOf(dictation);

	if (!text) {
		// A field opened by this same "send" shows, waiting for its words
		core.push(turnId);

		return done(SPOKEN.dictationEmpty);
	}

	core.dictation = null;
	const outcome = await execute(core, {
		action,
		paneId: pane.id,
		resultId: pane.resultId,
		args: { ...action.args, [dictation.field]: text },
		turnId,
		source,
	});
	const { pending } = core.workspace;

	if (outcome.status === 'needs_confirmation' && pending) {
		core.heldSend = { pendingId: pending.id, dictation };
	}

	if (outcome.status === 'refused') {
		restoreRefusedSend(core, dictation, turnId);
	}

	return outcome;
};

/** Something said or typed while dictating: one more piece of the text, or one of its commands. */
export const dictate = async (
	core: SessionCore,
	command: Extract<SessionCommand, { type: 'dictate' }>,
): Promise<Outcome> => {
	const { turnId, source } = command;
	let { text, pauses = [] } = command;
	const isOpening = Boolean(command.open) && !core.dictation;

	if (isOpening) {
		const opened = dictationOpenedBy(core, text);

		// The screen changed while this waited its turn: the words go nowhere rather than run as a request
		if (!opened) {
			return CAPTURED;
		}

		const { dictation, rest, taken } = opened;

		log.info('dictation started: its start word', {
			turnId,
			paneId: dictation.paneId,
			actionId: dictation.actionId,
		});
		openDictation(core, dictation);
		text = rest;
		pauses = pauses.map((p) => p - taken).filter((p) => p >= 0);
	}

	const { dictation } = core;

	// It ended while this waited its turn: the words are not a request either, so they go nowhere
	if (!dictation) {
		return CAPTURED;
	}

	const { pieces } = dictation;
	const step = dictationStep(dictation, text, pauses);

	switch (step.kind) {
		case 'send':
			return sendDictation(core, turnId, source);
		case 'cancel':
			return cancelDictation(core, turnId);
		case 'append_then_send':
			core.dictation = { ...dictation, pieces: [...pieces, step.piece] };

			return sendDictation(core, turnId, source);
		case 'append':
			core.dictation = { ...dictation, pieces: [...pieces, step.piece] };
			break;
		case 'undo':
			core.dictation = { ...dictation, pieces: pieces.slice(0, -1) };
			break;
		case 'ignore':
			// Nothing is said during a dictation, so what was left out has to show
			if (isTooMuch(dictation, text)) {
				core.toast(SPOKEN.dictationFull);
			}

			break;
	}

	// A field just opened shows even when nothing was taken into it
	if (isOpening || core.dictation !== dictation) {
		core.push(turnId);
	}

	return CAPTURED;
};

/** The dictation's own buttons and text box. */
export const dictationOp = async (
	core: SessionCore,
	{ op, text, turnId }: Extract<SessionCommand, { type: 'dictation' }>,
): Promise<Outcome> => {
	const { dictation } = core;

	if (!dictation) {
		return done('');
	}

	switch (op) {
		case 'send':
			return sendDictation(core, turnId, 'click');
		case 'cancel':
			return cancelDictation(core, turnId);
		case 'set':
			core.dictation = { ...dictation, pieces: piecesOf(text ?? '') };
			core.push(turnId);

			return done('');
	}
};
