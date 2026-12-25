// A name and the form that changes it, on a session's and a group's details.
import { type FormEvent, useState } from 'react';
import { MAX_NAME_LENGTH } from '../../shared/fields.js';

interface NameItemProps {
	name: string;
	// Under the name: what crew calls it.
	note?: string | undefined;
	// Saved empty it goes back to crew's own name.
	canClear?: boolean;
	maxLength?: number;
	onSave: (name: string) => void;
}

export const NameItem = ({
	name,
	note,
	canClear = false,
	maxLength = MAX_NAME_LENGTH,
	onSave,
}: NameItemProps) => {
	const [typed, setTyped] = useState<string | null>(null);
	const words = typed?.trim() ?? '';

	const save = (event: FormEvent) => {
		event.preventDefault();

		if ((words || canClear) && words !== name) {
			onSave(words);
		}

		setTyped(null);
	};

	return (
		<div className="os-item">
			<div className="os-row">
				<b className="os-grow">Name</b>
				{typed === null && (
					<button type="button" className="btn sm" onClick={() => setTyped(name)}>
						Rename
					</button>
				)}
			</div>
			{typed === null ? (
				<small className="c-dim">
					{name}
					{note && note !== name ? ` · ${note}` : ''}
				</small>
			) : (
				<form className="os-form" onSubmit={save}>
					<label className="os-field">
						<span className="sr-only">New name</span>
						<input
							// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
							autoFocus
							value={typed}
							maxLength={maxLength}
							onFocus={(event) => event.target.select()}
							onChange={(event) => setTyped(event.target.value)}
						/>
					</label>
					{canClear && <small className="c-dim">Empty, it goes back to crew's own name.</small>}
					<div className="os-btns">
						<button type="submit" className="btn sm primary" disabled={!words && !canClear}>
							Save
						</button>
						<button type="button" className="btn sm ghost" onClick={() => setTyped(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}
		</div>
	);
};
