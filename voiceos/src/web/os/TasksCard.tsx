// The workstream's open tasks beside its session: one opens in the big card; New task adds one. It
// follows the tasks live and reports them.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useEffect, useMemo, useState } from 'react';
import { stateOfTask, toneOfTask } from './look.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { useTurnGuard } from './use-turn-guard.js';
import { openTasksOf, type TasksPaneData } from './tools/side-tools.js';
import { useLiveReport } from './use-live-report.js';

export const TasksCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<TasksPaneData, { workstream: string }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const guard = useTurnGuard();
	const [title, setTitle] = useState<string | null>(null);
	// The title sent: the form stays, its words in it, until the task shows in the list. A task that
	// never comes (refused, gone wrong) leaves them there for another try.
	const [sent, setSent] = useState<string | null>(null);
	const { label } = loaded;
	const fresh = useMemo(
		() =>
			overview.isLoaded ? { label, tasks: openTasksOf(overview.tasks, fields.workstream) } : null,
		[label, overview, fields.workstream],
	);
	const data = fresh ?? loaded;

	useLiveReport(fresh, report);

	useEffect(() => {
		if (sent !== null && data.tasks.some((task) => task.title === sent)) {
			setSent(null);
			setTitle(null);
		}
	}, [sent, data.tasks]);

	const close = () => {
		setSent(null);
		setTitle(null);
	};

	const create = () => {
		const words = title?.trim();

		if (words) {
			setSent(words);
			guard.hold('new_task', () => run('new_task', { title: words }));
		}
	};

	return (
		<SideFrame label="Tasks">
			{data.tasks.length === 0 && <div className="os-item c-dim">No open tasks.</div>}
			{data.tasks.map((task) => (
				<button
					key={task.ref}
					type="button"
					className="os-row-btn"
					onClick={() => run(`open:${task.ref}`)}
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
						create();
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
							disabled={!title.trim() || guard.isHeld('new_task')}
						>
							Add task
						</button>
						<button type="button" className="btn sm ghost" onClick={close}>
							Cancel
						</button>
					</div>
				</form>
			)}
		</SideFrame>
	);
};
