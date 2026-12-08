// A list opened as the big card: every workstream's tasks, or the active sessions as Chat groups them
// (the inactive ones behind a quiet toggle at the end). A row opens its session; one not started
// starts (a task) or is activated (a workstream) first. It follows the shared lists live and reports
// them.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useMemo } from 'react';
import type { SessionsQuery, ListRow } from './lists.js';
import { useOverview, usePane } from './os-context.js';
import { type ListPaneData, listViewOf } from './tools/list-tools.js';
import { VoiceBar } from './VoiceBar.js';
import { useLiveReport } from './use-live-report.js';

const ACTION_LABELS: Record<ListRow['action'], string> = {
	open: 'Open',
	start: 'Start',
	activate: 'Activate',
};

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
			Show all {sessions.total} sessions
		</button>
	) : null;
};

export const ListCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<ListPaneData, SessionsQuery | object>) => {
	const overview = useOverview();
	const { tool, run, title, subtitle } = usePane();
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
				{data.groups.length === 0 && <div className="os-empty">{view.empty}</div>}
				{data.groups.map((group) => (
					<section
						key={group.groupId ?? group.head}
						className="os-group"
						aria-label={group.head}
						data-group={group.groupId}
					>
						<div className="os-lbl">
							{group.head}
							{group.isOffline && <span className="c-crit"> · offline</span>}
						</div>
						{group.rows.map((row) => (
							<div key={row.id} className="os-list-row" data-ref={row.id}>
								<span className={`dot ${row.tone}`} />
								<span className="os-row-text">
									<b>{row.title}</b>
									<small>
										{row.sub}
										{row.isOffline && !group.isOffline && row.state !== 'Offline' && (
											<span className="c-crit"> · offline</span>
										)}
									</small>
								</span>
								<span className={`os-row-state tone-${row.tone}`}>{row.state}</span>
								<button type="button" className="btn sm" onClick={() => run(actionIdOf(row))}>
									{ACTION_LABELS[row.action]}
								</button>
							</div>
						))}
					</section>
				))}
				<SessionsToggle data={data} run={run} />
			</div>
			<VoiceBar hint={view.hint} />
		</section>
	);
};
