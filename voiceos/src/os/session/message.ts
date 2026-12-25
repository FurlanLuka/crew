// Words said to what a pane shows: they run its direct action as they were said.
import { createLogger } from '../../log.js';
import { directParamOf } from '../../shared/os-protocol.js';
import { centreOf, stillOffers } from '../rules/workspace-rules.js';
import type { SessionCommand } from './command.js';
import type { SessionCore } from './core.js';
import { execute } from './execute.js';
import { codeOf, DELIVERED, type Outcome, refused, SPOKEN } from './outcome.js';

const log = createLogger('os');

/**
 * Read against the pane as it is now: an ask that opened since takes the action's `direct` away, and the words
 * must not answer it. Words that do not go are handed to the page, which keeps them in the pane's box.
 */
export const message = async (
	core: SessionCore,
	{ action, paneId, text, turnId }: Extract<SessionCommand, { type: 'message' }>,
): Promise<Outcome> => {
	const keep = (outcome: Extract<Outcome, { status: 'refused' }>): Outcome => {
		log.info('message not sent: kept in its box', { turnId, paneId, code: codeOf(outcome) });
		core.emit({ type: 'unsent', args: action.args, text });

		return { ...outcome, speech: SPOKEN.keptInBox(outcome.speech) };
	};
	const { pending } = core.workspace;

	if (pending) {
		return keep(
			refused(
				'STALE_ACTION',
				SPOKEN.anotherPending(pending.action.confirm ?? `${pending.action.label}?`),
			),
		);
	}

	const pane = centreOf(core.workspace).find((p) => p.id === paneId);
	const offered =
		pane && stillOffers(pane, action)
			? pane.result.actions.find((each) => each.id === action.id)
			: undefined;
	const field = offered && directParamOf(offered);

	if (!pane || !offered || !field) {
		return keep(refused('STALE_ACTION', SPOKEN.notSent));
	}

	// The pane's result as it is now: the message before this one reloaded it
	const outcome = await execute(core, {
		action: offered,
		paneId,
		resultId: pane.resultId,
		args: { ...offered.args, [field]: text },
		turnId,
		source: 'transcript',
	});

	if (outcome.status === 'refused') {
		return keep(outcome);
	}

	if (outcome.status !== 'done') {
		return outcome;
	}

	log.info('message sent', { turnId, paneId, length: text.length });

	return DELIVERED;
};
