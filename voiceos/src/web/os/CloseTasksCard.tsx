// The question before tasks close: what the words matched, then Close or Keep. Nothing closes until
// its yes, said or clicked.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { countOf } from '../count.js';
import { stateOfTask, toneOfTask } from './look.js';
import { describeChoice, describeCloseQuestion } from './task-filters.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { stillOpen, type CloseTasksData } from './tools/task-tools.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

export const CloseTasksCard = ({ data: loaded, report }: ToolViewProps<CloseTasksData, object>) => {
	const overview = useOverview();
	// Only ever fewer than it asked about: a task that came since was never part of the question.
	const fresh = useMemo(
		() => (overview.isLoaded && !overview.error ? stillOpen(loaded, overview.tasks) : null),
		[loaded, overview],
	);
	const data = fresh ?? loaded;

	useLiveReport(fresh === loaded ? null : fresh, report);

	const { run } = usePane();
	const guard = useTurnGuard();
	const count = data.matches.length;

	return (
		<SideFrame label="Close tasks">
			{data.problem && <div className="os-item c-dim">{data.problem}</div>}
			{!data.problem && count === 0 && (
				<div className="os-item c-dim">No {data.filter} to close.</div>
			)}
			{count > 0 && (
				<div className="os-item">
					<b>
						{data.isChoice ? describeChoice(data.matches) : describeCloseQuestion(data.matches)}
					</b>
				</div>
			)}
			{data.matches.map((task) => (
				<div key={task.ref} className="os-row-btn" data-ref={task.ref}>
					<span className={`dot ${toneOfTask(task)}`} />
					<span className="os-row-text">
						<b>{task.title}</b>
						<small className="os-mono">
							{data.scope === 'every workstream' ? task.workstream : ''}#{task.n}
						</small>
					</span>
					<span className={`os-row-state tone-${toneOfTask(task)}`}>{stateOfTask(task)}</span>
					{data.isChoice && (
						<button
							type="button"
							className="btn sm"
							aria-label={`Close ${task.title}`}
							onClick={() => run(`close_one:${task.ref}`)}
						>
							Close
						</button>
					)}
				</div>
			))}
			{count > 0 && !data.isChoice && (
				<div className="os-btns">
					<button type="button" className="btn sm ghost" onClick={() => run('keep')}>
						Keep
					</button>
					<button
						type="button"
						className="btn sm danger"
						disabled={guard.isHeld('close_listed')}
						onClick={() => guard.hold('close_listed', () => run('close_listed'))}
					>
						Close {countOf(count, 'task')}
					</button>
				</div>
			)}
		</SideFrame>
	);
};
