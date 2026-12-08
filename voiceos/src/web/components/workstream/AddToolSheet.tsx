// A tool is a name on a button and the prompt it sends. Where it runs is picked each time it is
// clicked, so the sheet asks for neither a place nor a session. Editing one is the same sheet.
import { useState } from 'react';
import { TASK_LIMITS, type ToolInfo } from '../../../shared/tasks.js';
import type { Dispatch } from '../../types.js';
import { Sheet } from './Sheet.js';

interface AddToolSheetProps {
	dispatch: Dispatch;
	// The tool being edited; none for a new one.
	tool?: ToolInfo;
	onClose: () => void;
}

export const AddToolSheet = ({ dispatch, tool, onClose }: AddToolSheetProps) => {
	const [name, setName] = useState(tool?.name ?? '');
	const [prompt, setPrompt] = useState(tool?.prompt ?? '');
	// A tool runs as a task's title and body: over their limits it is said here, never cut.
	const tooLong =
		name.trim().length > TASK_LIMITS.toolName
			? `The name is over ${TASK_LIMITS.toolName} characters.`
			: prompt.trim().length > TASK_LIMITS.body
				? `What it sends is over ${TASK_LIMITS.body} characters.`
				: '';
	const isReady = name.trim() !== '' && prompt.trim() !== '' && !tooLong;

	const save = () => {
		if (!isReady) {
			return;
		}

		dispatch(
			tool
				? { type: 'tool_set', id: tool.id, name: name.trim(), prompt: prompt.trim() }
				: { type: 'tool_add', name: name.trim(), prompt: prompt.trim() },
		);
		onClose();
	};

	return (
		<Sheet title={tool ? 'Edit tool' : 'New tool'} onSubmit={save} onClose={onClose}>
			<label className="nsd-field">
				<span className="nsd-label">Name on the button</span>
				<input
					type="text"
					autoComplete="off"
					placeholder="Tighten the tests"
					value={name}
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<label className="nsd-field">
				<span className="nsd-label">What it sends</span>
				<textarea
					rows={5}
					placeholder="Look at the tests for what we just changed and add the cases that would have caught a regression."
					value={prompt}
					onChange={(event) => setPrompt(event.target.value)}
				/>
			</label>
			<p className="nsd-hint">
				Where it runs is picked when you click it: here in the main session, or in a new task.
			</p>
			<div className="nsd-actions">
				{tool ? (
					<button
						type="button"
						className="btn ghost danger"
						onClick={() => {
							dispatch({ type: 'tool_rm', id: tool.id });
							onClose();
						}}
					>
						Delete
					</button>
				) : null}
				<span className="nsd-hint">{tooLong}</span>
				<button type="button" className="btn ghost" onClick={onClose}>
					Cancel
				</button>
				<button type="submit" className="btn primary" disabled={!isReady}>
					{tool ? 'Save' : 'Add tool'}
				</button>
			</div>
		</Sheet>
	);
};
