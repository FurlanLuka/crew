// A list opened as the big card: every workstream's tasks, or every machine's sessions. A row opens
// its session; one not started starts (a task) or is activated (a workstream) first. It follows the
// shared lists live and reports them.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useEffect, useMemo } from 'react';
import type { ListRow } from './lists.js';
import { machineTitle } from './look.js';
import { useOverview, usePane } from './os-context.js';
import { type ListPaneData, toSessionsList, toTasksList } from './tools/list-tools.js';
import { TOOL } from '../../shared/genui-tools.js';
import { VoiceBar } from './VoiceBar.js';

const TITLES = {
	[TOOL.allTasks]: ['All tasks', 'every workstream, every machine · newest first'],
	[TOOL.sessions]: ['Sessions', 'each machine’s workstreams and plain sessions'],
} as const;

const ACTION_LABELS: Record<ListRow['action'], string> = {
	open: 'Open',
	start: 'Start',
	activate: 'Activate',
};

// "This Mac and studio-mini", "This Mac, studio-mini and build-box".
const joinNames = (names: string[]): string =>
	names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const actionIdOf = (row: ListRow): string =>
	row.action === 'open' ? `open:${row.id}` : `${row.action}:${row.id}`;

export const ListCard = ({ data: loaded, report }: ToolViewProps<ListPaneData, object>) => {
	const overview = useOverview();
	const { tool, run } = usePane();
	const isTasks = tool === TOOL.allTasks;
	// Only what it follows live is reported: a report becomes the pane's data, so one built from that
	// data would report itself again.
	const fresh = useMemo(
		() => (overview.isLoaded ? (isTasks ? toTasksList(overview) : toSessionsList(overview)) : null),
		[overview, isTasks],
	);
	const data = fresh ?? loaded;
	const [title, tasksSub] = TITLES[isTasks ? TOOL.allTasks : TOOL.sessions];
	// The sessions are every machine's: the board names them.
	const sub = isTasks
		? tasksSub
		: joinNames([
				machineTitle(overview.machines, null),
				...overview.machines.map((machine) => machine.name),
			]);
	const needs = data.groups
		.flatMap((group) => group.rows)
		.filter((row) => row.tone === 'needs').length;

	useEffect(() => {
		if (fresh) {
			report(fresh);
		}
	}, [fresh, report]);

	return (
		<section className="os-card os-main os-screen" aria-label={title}>
			<div className="os-card-head">
				<div className="os-head-text">
					<h2>
						{title} <span className={`dot ${needs > 0 ? 'needs' : 'off'}`} />
					</h2>
					<p className="os-sub">{sub}</p>
				</div>
			</div>
			<div className="os-list">
				{data.groups.length === 0 && (
					<div className="os-empty">
						{isTasks ? 'No tasks yet.' : 'No sessions yet. Make a workstream in Set up.'}
					</div>
				)}
				{data.groups.map((group) => (
					<section key={group.head} className="os-group" aria-label={group.head}>
						<div className="os-lbl">
							{group.head}
							{group.isOffline && <span className="c-crit"> · offline</span>}
						</div>
						{group.rows.map((row) => (
							<div key={row.id} className="os-list-row" data-ref={row.id}>
								<span className={`dot ${row.tone}`} />
								<span className="os-row-text">
									<b>{row.title}</b>
									<small>{row.sub}</small>
								</span>
								<span className={`os-row-state tone-${row.tone}`}>{row.state}</span>
								<button type="button" className="btn sm" onClick={() => run(actionIdOf(row))}>
									{ACTION_LABELS[row.action]}
								</button>
							</div>
						))}
					</section>
				))}
			</div>
			<VoiceBar
				hint={
					isTasks
						? 'Say which to open: “open the checkout task”'
						: 'Say which to open: “open store-front”'
				}
			/>
		</section>
	);
};
