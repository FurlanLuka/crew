// A workstream's new name: its checkouts move and crew's branches are renamed with it.
import { type FormEvent, useState } from 'react';
import { isOk, useCrewAction } from '../crew/api.js';
import { PageHead, ResultLine, type SetupContext } from '../crew/common.js';

interface RenameWorkstreamProps {
	ctx: SetupContext;
	workstreamRef: string;
}

export const RenameWorkstream = ({ ctx, workstreamRef }: RenameWorkstreamProps) => {
	const [project = ''] = workstreamRef.split('/');
	const [name, setName] = useState('');
	const action = useCrewAction(ctx.machine);
	const next = name.trim();

	const submit = async (event: FormEvent) => {
		event.preventDefault();

		if (
			next &&
			isOk(await action.run({ type: 'rename_workstream', ref: workstreamRef, name: next }))
		) {
			ctx.go({ page: 'workstream', ref: `${project}/${next}` });
		}
	};

	return (
		<section className="page" aria-label={`Rename ${workstreamRef}`}>
			<PageHead
				title={`Rename ${workstreamRef}`}
				lead="Moves its checkouts and renames crew's branches. Refused while its servers run or setup is busy with it."
			/>
			<form onSubmit={(event) => void submit(event)}>
				<label className="field">
					<span>New name</span>
					<input
						type="text"
						autoComplete="off"
						value={name}
						onChange={(event) => setName(event.target.value)}
					/>
					<small>
						becomes{' '}
						<b>
							{project}/{next || '<name>'}
						</b>
					</small>
				</label>
				<ResultLine reply={action.last && !isOk(action.last) ? action.last : null} />
				<div className="form-actions">
					<button type="submit" className="btn primary" disabled={!next || action.isBusy}>
						Rename
					</button>
					<button
						type="button"
						className="btn ghost"
						onClick={() => ctx.go({ page: 'workstream', ref: workstreamRef })}
					>
						Cancel
					</button>
				</div>
			</form>
		</section>
	);
};
