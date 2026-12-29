// Clicks, answers to a confirmation, and what panes report about themselves.
import { createLogger } from '../../log.js';
import { dictatedParamOf, type ReportedPane, unboundVerbatimOf } from '../../shared/os-protocol.js';
import { acceptedArgs } from '../rules/decide.js';
import { centreOf, findPane, stillOffers, updatePane } from '../rules/workspace-rules.js';
import type { SessionCommand } from './command.js';
import type { SessionCore } from './core.js';
import { restoreRefusedSend, takeHeldSend } from './dictation-state.js';
import { execute } from './execute.js';
import { askToSettle, done, type Outcome, refused, SPOKEN } from './outcome.js';

const log = createLogger('os');

type Click = Extract<SessionCommand, { type: 'click' }>;

/** The action clicked, on the pane it was shown on, or on any in the centre when the click was not on a pane. */
const findClicked = (core: SessionCore, { paneId, resultId, actionId, isOnAnyCard }: Click) => {
	for (const pane of centreOf(core.workspace)) {
		const action = pane.result.actions.find((a) => a.id === actionId);

		if (action && (isOnAnyCard || (pane.id === paneId && pane.resultId === resultId))) {
			return { pane, action };
		}
	}

	return null;
};

export const click = async (core: SessionCore, clicked: Click): Promise<Outcome> => {
	const { paneId, actionId, args, turnId } = clicked;
	const found = findClicked(core, clicked);

	if (!found) {
		log.info('click refused: stale', { turnId, paneId, actionId });
		core.push(turnId);

		return refused('STALE_ACTION', SPOKEN.staleClick);
	}

	const { pane, action } = found;
	const bound = { ...action.args, ...acceptedArgs(action.params, args ?? {}) };
	const boundAction = { ...action, args: bound };

	// A click brings no words of its own: the pane passes them (`run(id, { text })`), a dictated field
	// opens for them, and for any other the person is asked
	if (unboundVerbatimOf(boundAction).length && !dictatedParamOf(boundAction)) {
		return askToSettle('MISSING_VALUE', SPOKEN.ownWords);
	}

	return execute(core, {
		action,
		paneId: pane.id,
		resultId: pane.resultId,
		args: bound,
		turnId,
		source: 'click',
	});
};

/** Answers the confirmation the person saw: a yes for one that has since been replaced does nothing. */
export const confirm = async (
	core: SessionCore,
	{ answer, pendingId, turnId, source }: Extract<SessionCommand, { type: 'confirm' }>,
): Promise<Outcome> => {
	const { pending } = core.workspace;

	if (!pending) {
		return refused('NOTHING_PENDING', SPOKEN.nothingPending);
	}

	if (pending.id !== pendingId) {
		log.info('confirmation refused: a different one is pending', {
			turnId,
			pendingId,
			current: pending.id,
		});
		core.push(turnId);

		return refused(
			'STALE_CONFIRM',
			SPOKEN.anotherPending(pending.action.confirm ?? `${pending.action.label}?`),
		);
	}

	if (answer === 'no') {
		core.dropPending();
		core.push(turnId);

		return done(SPOKEN.nothingChanged);
	}

	const held = takeHeldSend(core, pending.id);
	const outcome = await execute(core, {
		action: pending.action,
		paneId: pending.paneId,
		resultId: pending.resultId,
		args: pending.args,
		turnId,
		source,
		isConfirmed: true,
	});

	if (held && outcome.status === 'refused') {
		restoreRefusedSend(core, held, turnId);
	}

	return outcome;
};

/**
 * A report is the same result, fresher: the result id stays, so clicks, chips and a waiting confirmation
 * made on it still hold. One for a result that was reloaded or closed meanwhile is dropped.
 */
export const report = (core: SessionCore, panes: ReportedPane[]): void => {
	const before = core.workspace;

	for (const { paneId, resultId, result } of panes) {
		if (findPane(core.workspace, paneId)?.resultId !== resultId) {
			log.debug('report dropped: result gone', { paneId, resultId });
			continue;
		}

		// Its own fresh data is on screen now, whatever an earlier refresh failed to bring
		core.workspace = updatePane(core.workspace, paneId, { result, stale: false });
		const { pending } = core.workspace;
		const pane = findPane(core.workspace, paneId);

		// "Cancel order 42?" was asked of a pane that no longer offers it: a yes must not run it
		if (pending?.paneId === paneId && pane && !stillOffers(pane, pending.action)) {
			log.info('pending confirmation dropped: no longer offered', { paneId });
			core.dropPending();
		}
	}

	if (core.workspace !== before) {
		core.push(null);
	}
};
