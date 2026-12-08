// A task's one status block, at the top of its screen: its status, one sentence, label/value lines,
// and the actions that fit where it stands. The same block for every task, whatever it is about.
import type { Session } from '../../../shared/protocol.js';
import type { TaskInfo } from '../../../shared/tasks.js';
import type { Dispatch } from '../../types.js';
import { describeStatusBlock, listTaskActions, toTaskAction } from '../../workstream.js';
import { Markdown } from '../Markdown.js';

interface TaskStatusBlockProps {
	task: TaskInfo;
	taskRef: string;
	session: Session | undefined;
	dispatch: Dispatch;
	now: number;
}

export const TaskStatusBlock = ({
	task,
	taskRef,
	session,
	dispatch,
	now,
}: TaskStatusBlockProps) => {
	const block = describeStatusBlock(task, now);
	const actions = listTaskActions(task, session);

	return (
		<section className="ws-pin" aria-label="Status">
			<div className="ws-state">
				<i className={`dot ${block.dot}`} />
				{block.label}
				{block.note && <span className="ws-quiet">{block.note}</span>}
			</div>
			{block.sentence && <p>{block.sentence}</p>}
			{block.body && (
				<div className="ws-body">
					<Markdown text={block.body} />
				</div>
			)}
			{block.facts.length > 0 && (
				<dl className="ws-facts">
					{block.facts.map((fact) => (
						<div key={fact.label}>
							<dt>{fact.label}</dt>
							<dd>{fact.value}</dd>
						</div>
					))}
				</dl>
			)}
			<div className="ws-acts">
				{actions.map((action) => (
					<button
						key={action.kind}
						type="button"
						className={`btn sm ${action.isPrimary ? 'primary' : 'soft'}`}
						data-action={action.kind}
						onClick={() => dispatch(toTaskAction(action.kind, taskRef))}
					>
						{action.label}
					</button>
				))}
			</div>
		</section>
	);
};
