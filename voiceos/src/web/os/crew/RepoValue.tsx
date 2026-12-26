// A value a repo gets in every workstream (a shared key), set here because Crew never takes a secret.
// crew alone gets it: the card lists its name after, never the value.
import { type FormEvent, useState } from 'react';
import { isOk, useCrewAction } from '../../crew/api.js';
import { ResultLine } from '../../crew/common.js';
import { toFixedValueCommand } from '../../crew/worktree.js';

interface RepoValueProps {
	machine: string;
	name: string;
	onSet: () => void;
}

export const RepoValue = ({ machine, name, onSet }: RepoValueProps) => {
	const action = useCrewAction(machine);
	const [text, setText] = useState('');
	const command = toFixedValueCommand(name, text);

	const submit = async (event: FormEvent) => {
		event.preventDefault();

		if (command && isOk(await action.run(command))) {
			setText('');
			onSet();
		}
	};

	return (
		<details className="fold">
			<summary>Set a value for every workstream</summary>
			<div className="fold-body">
				<p className="m">
					{name} gets it wherever it is checked out. A value set on one workstream wins over it.
				</p>
				<form
					className="ov-add"
					aria-label="Set a value for every workstream"
					onSubmit={(event) => void submit(event)}
				>
					<input
						type="text"
						aria-label="Variable and value"
						placeholder="STRIPE_KEY=sk_test_…"
						autoComplete="off"
						value={text}
						onChange={(event) => setText(event.target.value)}
					/>
					<button type="submit" className="btn sm" disabled={!command || action.isBusy}>
						Set value
					</button>
				</form>
				<ResultLine reply={action.last} />
			</div>
		</details>
	);
};
