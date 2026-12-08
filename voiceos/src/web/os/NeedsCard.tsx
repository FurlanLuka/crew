// Everything waiting on the developer, oldest first, beside what is open: one opens the session that
// answers it. It follows the shared lists live and reports them.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useMemo } from 'react';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { type NeedsPaneData, toNeedsList } from './tools/list-tools.js';
import { useLiveReport } from './use-live-report.js';

export const NeedsCard = ({ data: loaded, report }: ToolViewProps<NeedsPaneData, object>) => {
	const overview = useOverview();
	const { run } = usePane();
	// One click, one step: closing the card too would be a second step for ⌘Z. It stays beside the
	// group it was opened from, which is parked.
	const open = (id: string) => run(`open:${id}`);

	const fresh = useMemo(() => (overview.isLoaded ? toNeedsList(overview) : null), [overview]);
	const data = fresh ?? loaded;

	useLiveReport(fresh, report);

	return (
		<SideFrame label="Needs you">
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
