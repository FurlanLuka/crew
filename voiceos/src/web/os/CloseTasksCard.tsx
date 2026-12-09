// The question before tasks close: what the words matched, then Close or Keep. Nothing closes until
// its yes, said or clicked.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { countOf } from '../count.js';
import { stateOfTask, toneOfTask } from './look.js';
import { describeCloseQuestion } from './task-filters.js';
import { usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { CloseTasksData } from './tools/task-tools.js';
import { useTurnGuard } from './use-turn-guard.js';

export const CloseTasksCard = ({ data }: ToolViewProps<CloseTasksData, object>) => {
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
					<b>{describeCloseQuestion(data.matches)}</b>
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
				</div>
			))}
			{count > 0 && (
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
