// A new task by hand: what it should do, what it is about, and whether it starts from the main session's
// conversation. It goes straight to the chat API: pressing Add is the yes a spoken one is asked for.
import { type FormEvent, useState } from 'react';
import { TASK_LIMITS } from '../../shared/tasks.js';
import { taskCreateRequest } from './adapt.js';
import { useOsActions, useOverview } from './os-context.js';
import { describeAdded } from './tools/mutations.js';
import { useLanding } from './use-landing.js';

interface NewTaskFormProps {
	workstream: string;
	label: string;
	onClose: () => void;
}

export const NewTaskForm = ({ workstream, label, onClose }: NewTaskFormProps) => {
	const { act, toast } = useOsActions();
	const { tasks } = useOverview();
	const [title, setTitle] = useState('');
	const [body, setBody] = useState('');
	const [isFromMain, setIsFromMain] = useState(false);
	// The name sent, and the tasks there were: a new one under that name is this one.
	const [sent, setSent] = useState<{ name: string; known: Set<string> } | null>(null);
	const { landing, setLanding } = useLanding({
		hasLanded:
			sent !== null &&
			tasks.some(
				(task) =>
					task.workstream === workstream && task.title === sent.name && !sent.known.has(task.ref),
			),
		onLanded: () => {
			toast(describeAdded(label, sent?.name ?? ''), 'good');
			onClose();
		},
	});
	const isAdding = landing === 'sent';

	// A refusal is said and leaves the words here for another try.
	const add = async (event: FormEvent) => {
		event.preventDefault();

		const name = title.trim();

		if (!name || isAdding) {
			return;
		}

		setSent({ name, known: new Set(tasks.map((task) => task.ref)) });
		setLanding('sent');

		const result = await act(taskCreateRequest({ workstream, title: name, body, isFromMain }));

		if (!result.ok) {
			setSent(null);
			setLanding('idle');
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
			{landing === 'missing' && (
				<p className="c-dim">crew hasn't added it yet. Your words are still here.</p>
			)}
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
