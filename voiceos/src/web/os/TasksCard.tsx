// The workstream's open tasks beside its session: one opens in the big card; New task adds one. It
// follows the tasks live and reports them.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo, useState } from 'react';
import { stateOfTask, toneOfTask } from './look.js';
import { useOverview, usePane } from './os-context.js';
import { NewTaskForm } from './NewTaskForm.js';
import { SideFrame } from './SideFrame.js';
import { openTasksOf, type TasksPaneData } from './tools/side-tools.js';
import { useLiveReport } from './use-live-report.js';

export const TasksCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<TasksPaneData, { workstream: string }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const [isAdding, setIsAdding] = useState(false);
	const { label } = loaded;
	const fresh = useMemo(
		() =>
			overview.isLoaded ? { label, tasks: openTasksOf(overview.tasks, fields.workstream) } : null,
		[label, overview, fields.workstream],
	);
	const data = fresh ?? loaded;

	useLiveReport(fresh, report);

	return (
		<SideFrame label="Tasks">
			{data.tasks.length === 0 && <div className="os-item c-dim">No open tasks.</div>}
			{data.tasks.map((task) => (
				<div key={task.ref} className="os-row-btn os-task-row" data-ref={task.ref}>
					<span className={`dot ${toneOfTask(task)}`} />
					<button
						type="button"
						className="os-row-text os-row-press"
						onClick={() => run(`open:${task.ref}`)}
					>
						<b>{task.title}</b>
						<small className="os-mono">#{task.n}</small>
					</button>
					<span className={`os-row-state tone-${toneOfTask(task)}`}>{stateOfTask(task)}</span>
					<button
						type="button"
						className="btn sm ghost"
						aria-label={`Close ${task.title}`}
						onClick={() => run('close_tasks', { task: String(task.n) })}
					>
						Close
					</button>
				</div>
			))}
			{isAdding ? (
				<div className="os-item">
					<NewTaskForm
						workstream={fields.workstream}
						label={data.label}
						onClose={() => setIsAdding(false)}
					/>
				</div>
			) : (
				<div className="os-btns">
					<button type="button" className="btn sm ghost" onClick={() => setIsAdding(true)}>
						New task
					</button>
					<button type="button" className="btn sm ghost" onClick={() => run('closed_tasks')}>
						Show closed
					</button>
				</div>
			)}
		</SideFrame>
	);
};
