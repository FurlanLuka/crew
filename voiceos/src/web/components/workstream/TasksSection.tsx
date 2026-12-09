// The workstream's tasks, newest first, each with its status mark and one line; the one on screen is
// marked. Closed ones fold under a count: a closed task has no session to open, only its Reopen. Each
// row's actions (TaskRowActions) show on hover or focus on a desktop, behind a ⋯ on a phone.
import { type CSSProperties, type ReactNode, useState } from 'react';
import { toTaskRef } from '../../../shared/machine-ref.js';
import type { State } from '../../../shared/protocol.js';
import type { TaskInfo } from '../../../shared/tasks.js';
import { countOf } from '../../count.js';
import type { Dispatch } from '../../types.js';
import {
	describeTaskRow,
	listWorkstreamTasks,
	isTaskNeedingYou,
	taskDotOf,
	taskRowActions,
} from '../../workstream.js';
import { AgentsBadge } from './AgentsBadge.js';
import { TaskRowActions, TaskRowMore, usePendingAction } from './TaskRowActions.js';

interface TasksSectionProps {
	state: State;
	workstream: string;
	// The ref on screen: its row is marked.
	current: string;
	dispatch: Dispatch;
	now: number;
	onNewTask: () => void;
	// A running sub-agent's transcript, from a row's agents badge.
	onOpenAgent: (ref: string, taskId: string) => void;
	// No hover on a phone: each row's actions are behind its ⋯.
	isPhone?: boolean;
}

interface TaskRowProps {
	task: TaskInfo;
	taskRef: string;
	isOn: boolean;
	now: number;
	onOpen: () => void;
}

const TaskRow = ({ task, taskRef, isOn, now, onOpen }: TaskRowProps) => (
	<button
		type="button"
		className={`ws-row ${isOn ? 'on' : ''} ${isTaskNeedingYou(task) ? 'need' : ''}`}
		data-ref={taskRef}
		aria-current={isOn}
		onClick={onOpen}
	>
		<i className={`dot ${taskDotOf(task)}`} />
		<span className="ti">
			<span className="id">#{task.n}</span> {task.title}
		</span>
		<span className="ws-rowspace" />
		<span className="sub">{describeTaskRow(task, now)}</span>
	</button>
);

interface TaskItemProps {
	task: TaskInfo;
	taskRef: string;
	isPhone: boolean;
	dispatch: Dispatch;
	children: ReactNode;
	trailing?: ReactNode;
}

// A row with its controls in its right slot: a desktop's hover toolbar, a phone's ⋯.
const TaskItem = ({ task, taskRef, isPhone, dispatch, children, trailing }: TaskItemProps) => {
	const guard = usePendingAction(task, taskRef, dispatch);

	return (
		<div
			className="ws-rowwrap ws-taskwrap"
			// How many controls the title's line makes room for on hover (workstream.css).
			style={{ '--acts': taskRowActions(task).length } as CSSProperties}
		>
			{children}
			{isPhone ? (
				<TaskRowMore task={task} guard={guard} badge={trailing} />
			) : (
				<TaskRowActions task={task} guard={guard} badge={trailing} />
			)}
		</div>
	);
};

export const TasksSection = ({
	state,
	workstream,
	current,
	dispatch,
	now,
	onNewTask,
	onOpenAgent,
	isPhone = false,
}: TasksSectionProps) => {
	const [isClosedShown, setIsClosedShown] = useState(false);
	const { open, closed } = listWorkstreamTasks(state, workstream);

	return (
		<section className="ws-sec ws-tasks" aria-label="Tasks">
			<h3>
				Tasks
				<button type="button" className="ws-ib" aria-label="New task" onClick={onNewTask}>
					+
				</button>
			</h3>
			{open.length === 0 && closed.length === 0 && (
				<p className="ws-hint ws-pad">Tasks you add, and work an agent hands back, show up here.</p>
			)}
			{open.map((task) => {
				const ref = toTaskRef(workstream, task.n);

				return (
					<TaskItem
						key={task.n}
						task={task}
						taskRef={ref}
						isPhone={isPhone}
						dispatch={dispatch}
						trailing={<AgentsBadge state={state} sessionRef={ref} onOpen={onOpenAgent} />}
					>
						<TaskRow
							task={task}
							taskRef={ref}
							isOn={ref === current}
							now={now}
							onOpen={() => dispatch({ type: 'switch_view', view: { kind: 'session', ref } })}
						/>
					</TaskItem>
				);
			})}
			{closed.length > 0 && (
				<button
					type="button"
					className="ws-more"
					aria-expanded={isClosedShown}
					onClick={() => setIsClosedShown(!isClosedShown)}
				>
					{countOf(closed.length, 'closed', 'closed')}
				</button>
			)}
			{isClosedShown &&
				closed.map((task) => {
					const ref = toTaskRef(workstream, task.n);

					return (
						<TaskItem key={task.n} task={task} taskRef={ref} isPhone={isPhone} dispatch={dispatch}>
							<div className="ws-row closed" data-ref={ref}>
								<i className="dot ring" />
								<span className="ti">
									<span className="id">#{task.n}</span> {task.title}
								</span>
								<span className="ws-rowspace" />
								<span className="sub">{describeTaskRow(task, now)}</span>
							</div>
						</TaskItem>
					);
				})}
		</section>
	);
};
