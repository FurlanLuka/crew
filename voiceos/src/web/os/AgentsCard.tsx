// Every sub-agent running right now, across sessions, beside what is open: one opens its steps in the
// same place. It follows the shared lists live and reports them.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { formatAge } from '../../state/working.js';
import { useNow } from '../use-now.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { type AgentsPaneData, toAgentsList } from './tools/agents-tools.js';
import { useLiveReport } from './use-live-report.js';

const ELAPSED_TICK_MS = 5000;

export const AgentsCard = ({ data: loaded, report }: ToolViewProps<AgentsPaneData, object>) => {
	const overview = useOverview();
	const { run } = usePane();
	const now = useNow(ELAPSED_TICK_MS);
	const fresh = useMemo(() => (overview.isLoaded ? toAgentsList(overview) : null), [overview]);
	const data = fresh ?? loaded;

	useLiveReport(fresh, report);

	return (
		<SideFrame label="Running agents">
			{data.rows.length === 0 && (
				<div className="os-item c-dim">No sub-agents are running right now.</div>
			)}
			{data.rows.map((row) => (
				<button
					key={row.id}
					type="button"
					className="os-row-btn"
					onClick={() => run(`open:${row.id}`)}
				>
					<span className="dot running" />
					<span className="os-row-text">
						<b>{row.title}</b>
						<small className="os-mono">
							{row.session} · {row.type} · {formatAge(now - row.startedAt)}
						</small>
						{row.step && <small className="os-mono">{row.step}</small>}
					</span>
					<span className="c-dim">›</span>
				</button>
			))}
		</SideFrame>
	);
};
