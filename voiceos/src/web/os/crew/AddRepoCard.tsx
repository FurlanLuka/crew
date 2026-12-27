// A repo for crew to know: a Git link it clones, or a folder already here. How it installs and runs is
// worked out after, from its card.
import { type FormEvent, useState } from 'react';
import { titleOf } from '../../crew/everywhere.js';
import { LOCAL_MACHINE, refOn } from '../../../shared/machine-ref.js';
import { findRefusal, useCrewAction } from '../../crew/api.js';
import { ResultLine } from '../../crew/common.js';
import { planRepo } from '../../crew/repo-names.js';
import { usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { AskCrewRows } from './AskCrewRows.js';
import { describeWhere } from './ask-crew.js';
import { MachinePicker } from './MachinePicker.js';
import { useOutcome } from './use-outcome.js';
import { useCrewMachines } from './use-crew-machines.js';

export const AddRepoCard = ({ fields }: ToolViewProps<object, { machine?: string }>) => {
	const { run, close } = usePane();
	const machines = useCrewMachines();
	const [machine, setMachine] = useState(fields.machine ?? LOCAL_MACHINE);
	const action = useCrewAction(machine);
	const finish = useOutcome();
	const [source, setSource] = useState('');
	const [typedName, setTypedName] = useState<string | null>(null);
	const plan = planRepo({ source, name: typedName });
	const scanned =
		machine === LOCAL_MACHINE ? ' on this Mac' : describeWhere(machine, titleOf(machines, machine));

	// What one machine refused says nothing of the next.
	const pickMachine = (id: string) => {
		setMachine(id);
		action.clear();
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();

		if (!plan.command) {
			return;
		}

		finish({
			reply: await action.run(plan.command),
			name: plan.name,
			open: () => run('added', { repo: refOn(machine, plan.name) }),
		});
	};

	return (
		<SideFrame label="Add a repo">
			<form className="os-item os-form" onSubmit={(event) => void submit(event)}>
				<MachinePicker machines={machines} value={machine} onPick={pickMachine} />
				<label className="os-field">
					<span className="os-lbl">Git link or folder</span>
					<input
						autoComplete="off"
						autoCapitalize="off"
						spellCheck={false}
						placeholder="git@github.com:acme/billing.git"
						value={source}
						onChange={(event) => setSource(event.target.value)}
					/>
					<small className="c-dim">
						A link is cloned. A folder, like ~/code/billing, is used where it is
					</small>
				</label>
				{source.trim() !== '' && (
					<label className="os-field">
						<span className="os-lbl">Name</span>
						<input
							autoComplete="off"
							autoCapitalize="off"
							spellCheck={false}
							placeholder="billing"
							value={plan.name}
							onChange={(event) => setTypedName(event.target.value)}
						/>
					</label>
				)}
				<ResultLine reply={findRefusal(action.last)} />
				<div className="os-btns">
					<button
						type="submit"
						className="btn sm primary"
						disabled={!plan.command || action.isBusy}
					>
						{action.isBusy ? 'Adding…' : 'Add'}
					</button>
					<button type="button" className="btn sm ghost" onClick={close}>
						Cancel
					</button>
				</div>
			</form>
			<AskCrewRows head="Or ask Setup" asks={[`Find the repos${scanned}`]} />
		</SideFrame>
	);
};
