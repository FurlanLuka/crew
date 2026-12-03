// The workstream's open tasks beside its session: one opens in the big card; New task adds one.
import { useState } from 'react';
import { taskCreateRequest } from './adapt.js';
import { stateOfTask, toneOfTask } from './look.js';
import { useOsActions, useOverview } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { usePending } from './use-pending.js';

export const TasksCard = ({ workstream, label }: { workstream: string; label: string }) => {
	const overview = useOverview();
	const { open, act } = useOsActions();
	const pending = usePending();
	const [title, setTitle] = useState<string | null>(null);
	const tasks = overview.tasks.filter((task) => task.workstream === workstream && !task.isClosed);

	const create = async () => {
		const words = title?.trim();

		if (!words) {
			return;
		}

		const result = await pending.run('create', () =>
			act(taskCreateRequest(workstream, words), 'Task added'),
		);

		if (result?.ok) {
			setTitle(null);
		}
	};

	return (
		<SideFrame label="Tasks" title="Tasks" sub={`${label} · opening one takes the big card`}>
			{tasks.length === 0 && <div className="os-item c-dim">No open tasks.</div>}
			{tasks.map((task) => (
				<button
					key={task.ref}
					type="button"
					className="os-row-btn"
					onClick={() => open({ kind: 'session', ref: task.ref })}
				>
					<span className={`dot ${toneOfTask(task)}`} />
					<span className="os-row-text">
						<b>{task.title}</b>
						<small className="os-mono">#{task.n}</small>
					</span>
					<span className={`os-row-state tone-${toneOfTask(task)}`}>{stateOfTask(task)}</span>
				</button>
			))}
			{title === null ? (
				<div className="os-btns">
					<button type="button" className="btn sm ghost" onClick={() => setTitle('')}>
						New task
					</button>
				</div>
			) : (
				<form
					className="os-item"
					onSubmit={(event) => {
						event.preventDefault();
						void create();
					}}
				>
					<label className="os-field">
						<span className="os-lbl">What should it do?</span>
						<input
							// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
							autoFocus
							value={title}
							maxLength={200}
							onChange={(event) => setTitle(event.target.value)}
						/>
					</label>
					<div className="os-btns">
						<button
							type="submit"
							className="btn sm primary"
							disabled={!title.trim() || pending.isPending('create')}
						>
							Add task
						</button>
						<button type="button" className="btn sm ghost" onClick={() => setTitle(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}
		</SideFrame>
	);
};
