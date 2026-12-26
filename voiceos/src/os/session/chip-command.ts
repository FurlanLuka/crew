import { type ActionSpec, dictatedParamOf } from '../../shared/os-protocol.js';
import type { WorkspaceState } from '../rules/state.js';
import { findPane } from '../rules/workspace-rules.js';
import type { SessionCommand } from './command.js';

/**
 * A clicked chip runs its action directly, the way a click on the pane would. Only a chip whose action still
 * needs spoken values (a search's text) is said instead, so Haiku can fill them from the label.
 */
export type ChipPlan =
	| { kind: 'command'; command: SessionCommand }
	| { kind: 'say' }
	/** Nothing on screen matches the chip any more */
	| { kind: 'stale' };

interface ChipCommandParams {
	key: string;
	stamp: string | null;
	state: WorkspaceState;
	roots: ActionSpec[];
	turnId: string;
}

const PANE_ACTION = /^(p\d+)\.(.+)$/;

/** On a pane, a dictated field is not one of them: the click opens it, and its words come after. */
const needsSpokenValues = (action: ActionSpec, onPane = false): boolean => {
	const dictated = onPane ? dictatedParamOf(action) : null;

	return Object.keys(action.params).some((name) => !(name in action.args) && name !== dictated);
};

/** The command a chip's key means. Staleness of a pane's result or a confirmation is the command's to refuse. */
export const chipCommandOf = ({
	key,
	stamp,
	state,
	roots,
	turnId,
}: ChipCommandParams): ChipPlan => {
	const command = (c: SessionCommand): ChipPlan => ({ kind: 'command', command: c });

	switch (key) {
		case 'confirm_yes':
		case 'confirm_no':
			return stamp
				? command({
						type: 'confirm',
						answer: key === 'confirm_yes' ? 'yes' : 'no',
						pendingId: stamp,
						turnId,
						source: 'click',
					})
				: { kind: 'stale' };
		case 'builtin.close':
			return stamp ? command({ type: 'close', paneId: stamp, turnId }) : { kind: 'stale' };
		case 'builtin.close_all':
			return command({ type: 'close_all', turnId });
		case 'builtin.undo':
			return command({ type: 'undo', turnId });
	}

	if (key.startsWith('focus.')) {
		return command({ type: 'focus', groupId: key.slice('focus.'.length), turnId });
	}

	if (key.startsWith('root.')) {
		const action = roots.find((root) => root.id === key.slice('root.'.length));

		if (!action) {
			return { kind: 'stale' };
		}

		return needsSpokenValues(action)
			? { kind: 'say' }
			: command({
					type: 'execute',
					action,
					paneId: null,
					resultId: null,
					args: action.args,
					turnId,
					source: 'click',
				});
	}

	const [, paneId, actionId] = PANE_ACTION.exec(key) ?? [];
	const action = paneId
		? findPane(state, paneId)?.result.actions.find((a) => a.id === actionId)
		: undefined;

	if (!paneId || !actionId || !action || stamp === null) {
		return { kind: 'stale' };
	}

	return needsSpokenValues(action, true)
		? { kind: 'say' }
		: command({ type: 'click', paneId, resultId: stamp, actionId, turnId });
};
