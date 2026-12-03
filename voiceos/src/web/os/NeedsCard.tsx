// Everything waiting on the developer, oldest first, beside what is open: one opens the session that
// answers it. It follows the shared lists live and reports them.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useEffect, useMemo } from 'react';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { type NeedsPaneData, toNeedsList } from './tools/list-tools.js';

export const NeedsCard = ({ data: loaded, report }: ToolViewProps<NeedsPaneData, object>) => {
	const overview = useOverview();
	const { run, close } = usePane();

	// The board's Needs you closes once one of its rows is opened: the group it leaves behind is
	// parked without it.
	const open = (id: string) => {
		run(`open:${id}`);
		close();
	};

	// Only what it follows live is reported: a report becomes the pane's data.
	const fresh = useMemo(() => (overview.isLoaded ? toNeedsList(overview) : null), [overview]);
	const data = fresh ?? loaded;

	useEffect(() => {
		if (fresh) {
			report(fresh);
		}
	}, [fresh, report]);

	return (
		<SideFrame label="Needs you" title="Needs you" sub="Oldest first · open one to answer it">
			{data.rows.length === 0 && <div className="os-item c-dim">Nothing needs you right now.</div>}
			{data.rows.map((row) => (
				<button key={row.id} type="button" className="os-row-btn" onClick={() => open(row.id)}>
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
