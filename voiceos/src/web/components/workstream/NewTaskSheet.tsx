// A new task: a title, what it is about, whether its first run starts from the main session's
// conversation, and the workstream it belongs to: the one on screen, picked only where none is (no
// workstream given). Saved Not started; crew numbers it and the next listing shows it in the sidebar.
import { useState } from 'react';
import type { State } from '../../../shared/protocol.js';
import type { Dispatch } from '../../types.js';
import { listHomeProjects } from '../../workstream.js';
import { Sheet } from './Sheet.js';

interface NewTaskSheetProps {
	state: State;
	dispatch: Dispatch;
	// The workstream on screen; absent, the sheet asks which.
	workstream?: string;
	onClose: () => void;
}

export const NewTaskSheet = ({ state, dispatch, workstream, onClose }: NewTaskSheetProps) => {
	const [title, setTitle] = useState('');
	const [body, setBody] = useState('');
	const [isForked, setIsForked] = useState(false);
	const projects = listHomeProjects(state);
	const [picked, setPicked] = useState(projects[0]?.workstreams[0]?.ref ?? '');
	const target = workstream ?? picked;

	const save = () => {
		if (!title.trim() || !target) {
			return;
		}

		dispatch({
			type: 'task_add',
			workstream: target,
			title: title.trim(),
			...(body.trim() ? { body: body.trim() } : {}),
			...(isForked ? { forkMain: true as const } : {}),
		});
		onClose();
	};

	return (
		<Sheet
			title="New task"
			lead="Saved as a note until you start it. An agent works on it in its own scratch copy and hands back a result."
			onSubmit={save}
			onClose={onClose}
		>
			<label className="nsd-field">
				<span className="nsd-label">Title</span>
				<input
					type="text"
					autoComplete="off"
					placeholder="Cart totals round wrong in euros"
					value={title}
					onChange={(event) => setTitle(event.target.value)}
				/>
			</label>
			<label className="nsd-field">
				<span className="nsd-label">What it is about</span>
				<textarea
					rows={5}
					placeholder="What you know, what to find out, what done looks like."
					value={body}
					onChange={(event) => setBody(event.target.value)}
				/>
			</label>
			<label className="check-line">
				<input
					type="checkbox"
					checked={isForked}
					onChange={(event) => setIsForked(event.target.checked)}
				/>
				Start with the main session's context (summarised)
			</label>
			{workstream === undefined && (
				<label className="nsd-field">
					<span className="nsd-label">Workstream</span>
					<select value={picked} onChange={(event) => setPicked(event.target.value)}>
						{projects.map((project) => (
							<optgroup key={project.name} label={project.name || 'Plain sessions'}>
								{project.workstreams.map((row) => (
									<option key={row.ref} value={row.ref}>
										{row.name}
									</option>
								))}
							</optgroup>
						))}
					</select>
				</label>
			)}
			<div className="nsd-actions">
				<span className="nsd-hint">Or say: “new task: cart totals round wrong in euros”</span>
				<button type="button" className="btn ghost" onClick={onClose}>
					Cancel
				</button>
				<button type="submit" className="btn primary" disabled={!title.trim() || !target}>
					Save task
				</button>
			</div>
		</Sheet>
	);
};
