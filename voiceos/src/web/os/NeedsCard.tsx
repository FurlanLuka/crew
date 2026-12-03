// Everything waiting on the developer, oldest first: one opens the session that answers it.
import { listNeeds } from './needs.js';
import { useOsActions, useOverview } from './os-context.js';
import { SideFrame } from './SideFrame.js';

export const NeedsCard = () => {
	const overview = useOverview();
	const { open } = useOsActions();
	const needs = listNeeds(overview);

	return (
		<SideFrame label="Needs you" title="Needs you" sub="Oldest first · open one to answer it">
			{needs.length === 0 && <div className="os-item c-dim">Nothing needs you right now.</div>}
			{needs.map((row) => (
				<button
					key={row.id}
					type="button"
					className="os-row-btn"
					onClick={() => open(row.screen, row.side)}
				>
					<span className="dot needs" />
					<span className="os-row-text">
						<b>{row.title}</b>
						<small className="os-mono">{row.sub}</small>
					</span>
					<span className="c-dim">›</span>
				</button>
			))}
		</SideFrame>
	);
};
