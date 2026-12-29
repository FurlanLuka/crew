// A title typed: a new entry's, or an entry's new one.
import { type FormEvent, useState } from 'react';

// crew keeps a title on one line of the list.
const MAX_TITLE_CHARS = 80;

interface TitleFormProps {
	label: string;
	action: string;
	initial?: string;
	placeholder?: string;
	onSave: (title: string) => void;
	onCancel: () => void;
}

export const TitleForm = ({
	label,
	action,
	initial = '',
	placeholder,
	onSave,
	onCancel,
}: TitleFormProps) => {
	const [title, setTitle] = useState(initial);
	// A leading dash would read as a flag of crew's.
	const clean = title.trim().replace(/^[-\s]+/, '');
	const isReady = clean !== '' && clean !== initial;

	const save = (event: FormEvent) => {
		event.preventDefault();

		if (isReady) {
			onSave(clean);
		}
	};

	return (
		<form className="os-item os-form" onSubmit={save}>
			<label className="os-field">
				<span className="os-lbl">{label}</span>
				<input
					// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
					autoFocus
					value={title}
					maxLength={MAX_TITLE_CHARS}
					placeholder={placeholder}
					onChange={(event) => setTitle(event.target.value)}
				/>
			</label>
			<div className="os-btns">
				<button type="submit" className="btn sm primary" disabled={!isReady}>
					{action}
				</button>
				<button type="button" className="btn sm ghost" onClick={onCancel}>
					Cancel
				</button>
			</div>
		</form>
	);
};
