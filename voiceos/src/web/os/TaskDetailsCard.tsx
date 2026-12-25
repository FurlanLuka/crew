// One task beside the big card: where it stands, its facts, what it is about, and what can be done with it.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { canHandTask, canStartTask, startLabelOf, stateOfTask, toneOfTask } from './look.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { storyOf } from './task-story.js';
import type { TaskDetailsData } from './tools/task-views.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

export const TaskDetailsCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<TaskDetailsData, { ref: string }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const guard = useTurnGuard();
	const fresh = useMemo(
		() =>
			overview.isLoaded && !overview.error
				? { task: overview.tasks.find((each) => each.ref === fields.ref) ?? null }
				: null,
		[overview, fields.ref],
	);
	const { task } = fresh ?? loaded;

	useLiveReport(fresh, report);

	if (!task) {
		return (
			<SideFrame label="Task details">
				<div className="os-item c-dim">This task is gone.</div>
			</SideFrame>
		);
	}

	const story = storyOf(task, Date.now());
	const button = (id: string, label: string, look = '') => (
		<button
			type="button"
			className={`btn sm ${look}`}
			disabled={guard.isHeld(id)}
			onClick={() => guard.hold(id, () => run(id))}
		>
			{label}
		</button>
	);

	return (
		<SideFrame
			label="Task details"
			{...(task.isClosed ? { back: { label: 'Closed tasks', go: () => run('closed') } } : {})}
		>
			<div className="os-item">
				<div className="os-row">
					<span className={`dot ${toneOfTask(task)}`} />
					<b className="os-grow">{stateOfTask(task)}</b>
					<small className="c-dim">{story.note}</small>
				</div>
				{story.sentence && <p>{story.sentence}</p>}
			</div>
			{story.facts.length > 0 && (
				<dl className="os-item os-facts">
					{story.facts.map((fact) => (
						<div key={`${fact.label}:${fact.value}`}>
							<dt>{fact.label}</dt>
							<dd>{fact.value}</dd>
						</div>
					))}
				</dl>
			)}
			{task.body && (
				<div className="os-item">
					<span className="os-lbl">What it is about</span>
					<p className="os-body-text">{task.body}</p>
				</div>
			)}
			<div className="os-btns">
				{task.isClosed ? (
					button('reopen', 'Reopen', 'primary')
				) : (
					<>
						{button('open', 'Open')}
						{canStartTask(task) && button('start', startLabelOf(task), 'primary')}
						{task.isRunning && button('stop', 'Stop')}
						{canHandTask(task) && button('hand', 'Hand over')}
						{button('close_task', 'Close task', 'ghost')}
					</>
				)}
			</div>
		</SideFrame>
	);
};
