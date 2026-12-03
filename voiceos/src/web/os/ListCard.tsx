// A list opened as the big card: every workstream's tasks, or every machine's sessions. A row opens
// its session (a task not started starts first; an inactive workstream is activated first).
import { activateRequest, taskRequest } from './adapt.js';
import { groupSessions, groupTasks, type ListRow } from './lists.js';
import { useOsActions, useOverview } from './os-context.js';
import { usePending } from './use-pending.js';

const TITLES = {
	tasks: ['All tasks', 'every workstream, every machine · newest first'],
	sessions: ['Sessions', 'each machine’s workstreams and plain sessions'],
} as const;

const ACTION_LABELS: Record<ListRow['action'], string> = {
	open: 'Open',
	start: 'Start',
	activate: 'Activate',
};

export const ListCard = ({ list }: { list: 'tasks' | 'sessions' }) => {
	const overview = useOverview();
	const { open, act } = useOsActions();
	const pending = usePending();
	const groups =
		list === 'tasks'
			? groupTasks(overview.tasks, overview.machines)
			: groupSessions({ ...overview });
	const [title, sub] = TITLES[list];

	const run = (row: ListRow) =>
		pending.run(row.id, async () => {
			const ref = row.screen.ref;

			if (row.action === 'start') {
				await act(taskRequest(ref, 'start'));
			} else if (row.action === 'activate') {
				await act(activateRequest(ref));
			}

			open(row.screen);
		});

	return (
		<section className="os-card os-main os-screen" aria-label={title}>
			<div className="os-card-head">
				<div className="os-head-text">
					<h2>{title}</h2>
					<p className="os-sub">{sub}</p>
				</div>
			</div>
			<div className="os-list">
				{!overview.isLoaded && <div className="os-empty">Loading…</div>}
				{overview.isLoaded && groups.length === 0 && (
					<div className="os-empty">
						{list === 'tasks' ? 'No tasks yet.' : 'No sessions yet. Make a workstream in Set up.'}
					</div>
				)}
				{groups.map((group) => (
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
								<button
									type="button"
									className="btn sm"
									disabled={pending.isPending(row.id)}
									onClick={() => void run(row)}
								>
									{ACTION_LABELS[row.action]}
								</button>
							</div>
						))}
					</section>
				))}
			</div>
		</section>
	);
};
