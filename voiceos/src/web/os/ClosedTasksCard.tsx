// Closed tasks beside the big card: a row shows what the task was, Reopen brings it back.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { listClosedTasks } from './task-story.js';
import type { ClosedTasksData } from './tools/task-views.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

export const ClosedTasksCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<ClosedTasksData, { workstream?: string | undefined }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const guard = useTurnGuard();
	const fresh = useMemo(
		() =>
			overview.isLoaded && !overview.error
				? listClosedTasks(overview.tasks, fields.workstream)
				: null,
		[overview, fields.workstream],
	);
	const { tasks, total } = fresh ?? loaded;

	useLiveReport(fresh, report);

	return (
		<SideFrame
			label="Closed tasks"
			{...(fields.workstream ? { back: { label: 'Tasks', go: () => run('tasks') } } : {})}
		>
			{total === 0 && (
				<div className="os-item c-dim">
					No tasks closed in the last 7 days. Older ones: crew task ls --all
				</div>
			)}
			{tasks.map((task) => (
				<div key={task.ref} className="os-row-btn os-task-row" data-ref={task.ref}>
					<button
						type="button"
						className="os-row-text os-row-press"
						onClick={() => run(`open:${task.ref}`)}
					>
						<b>{task.title}</b>
						<small className="os-mono">
							{fields.workstream ? '' : task.workstream}#{task.n}
							{task.summary ? ` · ${task.summary}` : ''}
						</small>
					</button>
					<button
						type="button"
						className="btn sm ghost"
						aria-label={`Reopen ${task.title}`}
						disabled={guard.isHeld(task.ref)}
						onClick={() => guard.hold(task.ref, () => run(`reopen:${task.ref}`))}
					>
						Reopen
					</button>
				</div>
			))}
			{total > tasks.length && (
				<div className="os-foot-note c-dim">
					{total - tasks.length} more, and older ones: crew task ls --all
				</div>
			)}
		</SideFrame>
	);
};
