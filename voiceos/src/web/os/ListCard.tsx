// A list opened as the big card: every workstream's tasks, or the active sessions as Chat groups them
// (the inactive ones behind a quiet toggle at the end). A row's button opens its session; one not
// started starts (a task) or is activated (a workstream) first. The row itself shows a session's details
// beside the list (a task's row opens it), a group's name the group's. It follows the shared lists live
// and reports them.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import type { SessionsQuery, ListRow } from './lists.js';
import { countOf } from '../count.js';
import { HOME_ROOT } from './nav.js';
import { useOverview, usePane } from './os-context.js';
import { type ListPaneData, listViewOf } from './tools/list-tools.js';
import { OsRow } from './OsRow.js';
import { TOOL } from '../../shared/os-tools.js';
import { VoiceBar } from './VoiceBar.js';
import { useLiveReport } from './use-live-report.js';
import { useRootChip } from './use-root-chip.js';

const ACTION_LABELS: Record<ListRow['action'], string> = {
	open: 'Open',
	start: 'Start',
	activate: 'Activate',
};

// Close on a row opens the card that asks, for that task alone.
const closeArgsOf = (task: NonNullable<ListRow['task']>) => ({
	task: String(task.n),
	named: task.workstream,
});

const actionIdOf = (row: ListRow): string =>
	row.action === 'open' ? `open:${row.id}` : `${row.action}:${row.id}`;

// The sessions list's one way out of what it shows: back to every group, or the inactive ones too.
const SessionsToggle = ({ data, run }: { data: ListPaneData; run: (id: string) => void }) => {
	const sessions = data.sessions;

	if (!sessions) {
		return null;
	}

	const hidden = sessions.total - sessions.active;

	if (sessions.only || sessions.isShowingAll) {
		return (
			<button type="button" className="os-list-more" onClick={() => run('active')}>
				{sessions.only ? 'Show every group' : 'Show only active sessions'}
			</button>
		);
	}

	return hidden > 0 ? (
		<button type="button" className="os-list-more" onClick={() => run('all')}>
			Show all {countOf(sessions.total, 'session')}
		</button>
	) : null;
};

export const ListCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<ListPaneData, SessionsQuery | object>) => {
	const overview = useOverview();
	const roots = useRootChip();
	const { tool, run, title, subtitle, side, sideArgs } = usePane();
	const isSessions = tool === TOOL.sessions;
	const view = listViewOf(tool);
	const query = fields as SessionsQuery;
	const fresh = useMemo(
		() => (overview.isLoaded ? view.build(overview, { group: query.group, all: query.all }) : null),
		[overview, view, query.group, query.all],
	);
	const data = fresh ?? loaded;
	const needs = data.groups
		.flatMap((group) => group.rows)
		.filter((row) => row.tone === 'needs').length;

	// Crew is always there, first: with nothing else, the list still says how to start under it.
	const groups = data.groups.filter((group) => !group.isCrew);

	useLiveReport(fresh, report);

	return (
		<section className="os-card os-main os-screen" aria-label={title}>
			<div className="os-card-head">
				<div className="os-head-text">
					<h2>
						{title} <span className={`dot ${needs > 0 ? 'needs' : 'off'}`} />
					</h2>
					<p className="os-sub">{subtitle}</p>
				</div>
			</div>
			<div className="os-list">
				{data.groups.map((group) => (
					<section
						key={group.groupId ?? group.head}
						className="os-group"
						aria-label={group.head}
						data-group={group.groupId}
					>
						<div className="os-lbl">
							{group.groupId ? (
								<button
									type="button"
									className="os-lbl-btn"
									title={`${group.head}: rename it, take sessions out`}
									aria-pressed={side === TOOL.groupDetails && sideArgs.group === group.groupId}
									onClick={() => run('group_details', { group: group.groupId ?? '' })}
								>
									{group.head}
								</button>
							) : (
								group.head
							)}
							{group.isOffline && <span className="c-crit"> · offline</span>}
						</div>
						{group.rows.map(({ task, ...row }) => (
							<OsRow
								key={row.id}
								id={row.id}
								tone={row.tone}
								title={row.title}
								sub={row.sub}
								isOffline={Boolean(row.isOffline && !group.isOffline && row.state !== 'Offline')}
								state={row.state}
								isOn={side === TOOL.sessionDetails && sideArgs.ref === row.id}
								onPress={() =>
									isSessions ? run('details', { ref: row.id }) : run(`open:${row.id}`)
								}
								extra={
									task && {
										label: 'Close',
										press: () => run('close_tasks', closeArgsOf(task)),
									}
								}
								button={{
									label:
										row.action === 'start' && task?.hasRun ? 'Continue' : ACTION_LABELS[row.action],
									press: () => run(actionIdOf(row)),
									isRow: !isSessions && row.action === 'open',
								}}
							/>
						))}
					</section>
				))}
				{groups.length === 0 && (
					<div className="os-empty">
						<p>{view.empty}</p>
						{isSessions && (
							<div className="os-btns">
								<button type="button" className="btn primary" onClick={() => run('start')}>
									Start a session
								</button>
								<button type="button" className="btn ghost" onClick={() => run('new_workstream')}>
									Make a workstream
								</button>
							</div>
						)}
					</div>
				)}
				{!isSessions && (
					<div className="os-list-end">
						<button type="button" className="os-list-more" onClick={() => run('closed_tasks')}>
							Show closed tasks
						</button>
					</div>
				)}
				{isSessions && (
					<div className="os-list-end">
						<SessionsToggle data={data} run={run} />
						{groups.length > 0 && (
							<button type="button" className="os-list-more" onClick={() => run('start')}>
								Start a session
							</button>
						)}
						<button type="button" className="os-list-more" onClick={() => roots.run(HOME_ROOT)}>
							What you can do
						</button>
					</div>
				)}
			</div>
			<VoiceBar hint={view.hint} />
		</section>
	);
};
