// Everything waiting on the developer, oldest first: one opens the session that answers it (a
// failing server opens its workstream's servers). It follows the shared lists live and reports them.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useEffect, useMemo } from 'react';
import { useOverview, usePane } from './os-context.js';
import { type NeedsPaneData, toNeedsList } from './tools/list-tools.js';

export const NeedsCard = ({ data: loaded, report }: ToolViewProps<NeedsPaneData, object>) => {
	const overview = useOverview();
	const { run } = usePane();
	// Only what it follows live is reported: a report becomes the pane's data, so one built from that
	// data would report itself again.
	const fresh = useMemo(() => (overview.isLoaded ? toNeedsList(overview) : null), [overview]);
	const data = fresh ?? loaded;

	useEffect(() => {
		if (fresh) {
			report(fresh);
		}
	}, [fresh, report]);

	return (
		<section className="os-card os-main os-screen" aria-label="Needs you">
			<div className="os-card-head">
				<div className="os-head-text">
					<h2>Needs you</h2>
					<p className="os-sub">Oldest first · open one to answer it</p>
				</div>
			</div>
			<div className="os-list">
				{data.rows.length === 0 && <div className="os-empty">Nothing needs you right now.</div>}
				{data.rows.map((row) => (
					<button
						key={row.id}
						type="button"
						className="os-row-btn"
						onClick={() => run(`open:${row.id}`)}
					>
						<span className="dot needs" />
						<span className="os-row-text">
							<b>{row.title}</b>
							<small className="os-mono">{row.sub}</small>
						</span>
						<span className="c-dim">›</span>
					</button>
				))}
			</div>
		</section>
	);
};
