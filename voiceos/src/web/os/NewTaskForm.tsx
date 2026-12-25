// A new task by hand: what it should do, what it is about, and whether it starts from the main session's
// conversation. It goes straight to the chat API: pressing Add is the yes a spoken one is asked for.
import { type FormEvent, useState } from 'react';
import { TASK_LIMITS } from '../../shared/tasks.js';
import { taskCreateRequest } from './adapt.js';
import { useOsActions } from './os-context.js';
import { describeAdded } from './tools/mutations.js';

interface NewTaskFormProps {
	workstream: string;
	label: string;
	onClose: () => void;
}

export const NewTaskForm = ({ workstream, label, onClose }: NewTaskFormProps) => {
	const { act } = useOsActions();
	const [title, setTitle] = useState('');
	const [body, setBody] = useState('');
	const [isFromMain, setIsFromMain] = useState(false);
	const [isAdding, setIsAdding] = useState(false);

	// A refusal is said and leaves the words here for another try.
	const add = async (event: FormEvent) => {
		event.preventDefault();

		const name = title.trim();

		if (!name || isAdding) {
			return;
		}

		setIsAdding(true);

		const result = await act(
			taskCreateRequest({ workstream, title: name, body, isFromMain }),
			describeAdded(label, name),
		);

		setIsAdding(false);

		if (result.ok) {
			onClose();
		}
	};

	return (
		<form className="os-form" onSubmit={(event) => void add(event)}>
			<label className="os-field">
				<span className="os-lbl">What should it do?</span>
				<input
					// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
					autoFocus
					value={title}
					maxLength={TASK_LIMITS.title}
					onChange={(event) => setTitle(event.target.value)}
				/>
			</label>
			<label className="os-field">
				<span className="os-lbl">What it is about</span>
				<textarea
					rows={4}
					value={body}
					maxLength={TASK_LIMITS.body}
					placeholder="Optional: what you know, what to find out, what done looks like."
					onChange={(event) => setBody(event.target.value)}
				/>
			</label>
			<label className="os-check">
				<input
					type="checkbox"
					checked={isFromMain}
					onChange={(event) => setIsFromMain(event.target.checked)}
				/>
				Start with the main session's context (summarised)
			</label>
			<div className="os-btns">
				<button type="submit" className="btn sm primary" disabled={!title.trim() || isAdding}>
					{isAdding ? 'Adding…' : 'Add task'}
				</button>
				<button type="button" className="btn sm ghost" onClick={onClose}>
					Cancel
				</button>
			</div>
		</form>
	);
};
