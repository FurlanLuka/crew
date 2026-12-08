// What the last change to the machines could not do (an add or remove refused, machines.json not
// saved): on every screen, desktop and phone, until its ✕.
import type { State } from '../../shared/protocol.js';
import type { Dispatch } from '../types.js';

interface MachineNoticeProps {
	state: State;
	dispatch: Dispatch;
}

export const MachineNotice = ({ state, dispatch }: MachineNoticeProps) => {
	if (!state.machineNotice) {
		return null;
	}

	return (
		<div className="vo-notice machine-notice" role="alert">
			{state.machineNotice}{' '}
			<button
				type="button"
				className="linkish"
				aria-label="Dismiss"
				onClick={() => dispatch({ type: 'dismiss_machine_notice' })}
			>
				✕
			</button>
		</div>
	);
};
