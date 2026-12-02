// What 8.0 changed, said once after the update: shown on Home until it is read. Its first line leads.
import type { State } from '../../shared/protocol.js';
import type { Dispatch } from '../types.js';

interface UpgradeNoticeProps {
	state: State;
	dispatch: Dispatch;
}

export const UpgradeNotice = ({ state, dispatch }: UpgradeNoticeProps) => {
	if (!state.upgradeNotice) {
		return null;
	}

	const [lead, ...rest] = state.upgradeNotice.split('\n').filter((line) => line.trim());

	return (
		<section className="ws-upgrade" role="status" aria-label="What changed in 8.0">
			<div>
				<b>{lead}</b>
				{rest.map((line) => (
					<p key={line}>{line}</p>
				))}
			</div>
			<button
				type="button"
				className="btn sm"
				onClick={() => dispatch({ type: 'dismiss_upgrade_notice' })}
			>
				Got it
			</button>
		</section>
	);
};
