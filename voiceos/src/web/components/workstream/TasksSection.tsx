// The workstream's tasks, newest first, each with its status mark and one line; the one on screen is
// marked. Closed ones fold under a count, each with its Reopen: a closed task has no session to open.
import { useState } from 'react';
import { toTaskRef } from '../../../shared/machine-ref.js';
import type { State } from '../../../shared/protocol.js';
import type { TaskInfo } from '../../../shared/tasks.js';
import { countOf } from '../../count.js';
import type { Dispatch } from '../../types.js';
import { describeTaskRow, listWorkstreamTasks, TASK_DOT } from '../../workstream.js';
import { AgentsBadge } from './AgentsBadge.js';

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
		className={`ws-row ${isOn ? 'on' : ''} ${task.status === 'needs_you' ? 'need' : ''}`}
		data-ref={taskRef}
		aria-current={isOn}
		onClick={onOpen}
	>
		<i className={`dot ${TASK_DOT[task.status]}`} />
		<span className="ti">
			<span className="id">#{task.n}</span> {task.title}
		</span>
		<span />
		<span className="sub">{describeTaskRow(task, now)}</span>
	</button>
);

export const TasksSection = ({
	state,
	workstream,
	current,
	dispatch,
	now,
	onNewTask,
	onOpenAgent,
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
					<div key={task.n} className="ws-rowwrap">
						<TaskRow
							task={task}
							taskRef={ref}
							isOn={ref === current}
							now={now}
							onOpen={() => dispatch({ type: 'switch_view', view: { kind: 'session', ref } })}
						/>
						<AgentsBadge state={state} sessionRef={ref} onOpen={onOpenAgent} />
					</div>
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
				closed.map((task) => (
					<div key={task.n} className="ws-row closed" data-ref={toTaskRef(workstream, task.n)}>
						<i className="dot ring" />
						<span className="ti">{task.title}</span>
						<button
							type="button"
							className="btn sm ghost"
							onClick={() => dispatch({ type: 'task_reopen', ref: toTaskRef(workstream, task.n) })}
						>
							Reopen
						</button>
						<span className="sub">{describeTaskRow(task, now)}</span>
					</div>
				))}
		</section>
	);
};
