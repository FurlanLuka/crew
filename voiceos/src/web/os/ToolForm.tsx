// A saved tool by hand, new or changed: its name, and the words it sends or a task starts with.
import { type FormEvent, useState } from 'react';
import type { ApiTool } from '../../api/schema.js';
import { TASK_LIMITS } from '../../shared/tasks.js';
import { toolSaveRequest } from './adapt.js';
import { useOsActions } from './os-context.js';

interface ToolFormProps {
	// null: a new one.
	tool: ApiTool | null;
	onClose: () => void;
}

export const ToolForm = ({ tool, onClose }: ToolFormProps) => {
	const { act } = useOsActions();
	const [name, setName] = useState(tool?.name ?? '');
	const [prompt, setPrompt] = useState(tool?.prompt ?? '');
	const [isSaving, setIsSaving] = useState(false);
	const isReady = name.trim() !== '' && prompt.trim() !== '';

	const save = async (event: FormEvent) => {
		event.preventDefault();

		if (!isReady || isSaving) {
			return;
		}

		setIsSaving(true);

		const result = await act(
			toolSaveRequest(tool?.id ?? null, { name: name.trim(), prompt: prompt.trim() }),
			`Saved ${name.trim()}.`,
		);

		setIsSaving(false);

		if (result.ok) {
			onClose();
		}
	};

	return (
		<form className="os-item os-form" onSubmit={(event) => void save(event)}>
			<label className="os-field">
				<span className="os-lbl">Name</span>
				<input
					// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
					autoFocus
					value={name}
					maxLength={TASK_LIMITS.toolName}
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<label className="os-field">
				<span className="os-lbl">What it says to Claude</span>
				<textarea
					rows={5}
					value={prompt}
					maxLength={TASK_LIMITS.body}
					onChange={(event) => setPrompt(event.target.value)}
				/>
			</label>
			<div className="os-btns">
				<button type="submit" className="btn sm primary" disabled={!isReady || isSaving}>
					{isSaving ? 'Saving…' : 'Save tool'}
				</button>
				<button type="button" className="btn sm ghost" onClick={onClose}>
					Cancel
				</button>
			</div>
		</form>
	);
};
