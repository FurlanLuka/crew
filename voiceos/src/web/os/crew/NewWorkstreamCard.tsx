// A new workstream: the repos it holds, a name, the project it is listed under (worked out from the
// repos until one is typed), and the machine when there is more than one. Its own card follows the
// installs after. One of a folder, like another, or with a repo's real checkout is asked of Crew.
import { type FormEvent, useState } from 'react';
import { titleOf } from '../../crew/everywhere.js';
import { LOCAL_MACHINE, refOn } from '../../../shared/machine-ref.js';
import { findRefusal, useCrew, useCrewAction } from '../../crew/api.js';
import { ResultLine } from '../../crew/common.js';
import type { CrewProject, CrewWorkstream } from '../../crew/types.js';
import {
	describeNewWorkstream,
	listProjects,
	planWorkstream,
	suggestProject,
} from '../../crew/workstreams.js';
import { usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import { AskCrewRows } from './AskCrewRows.js';
import { describeWhere } from './ask-crew.js';
import { MachinePicker } from './MachinePicker.js';
import { useCrewMachines } from './use-crew-machines.js';
import { useOutcome } from './use-outcome.js';

const PROJECTS_LIST = 'os-crew-projects';

export const NewWorkstreamCard = () => {
	const { run, close } = usePane();
	const machines = useCrewMachines();
	const [machine, setMachine] = useState(LOCAL_MACHINE);
	const repos = useCrew<CrewProject[]>(machine, { type: 'ls_projects' });
	const workstreams = useCrew<CrewWorkstream[]>(machine, { type: 'ls_workstreams' });
	const action = useCrewAction(machine);
	const finish = useOutcome();
	const [typedProject, setTypedProject] = useState<string | null>(null);
	const [name, setName] = useState('');
	const [picks, setPicks] = useState<string[]>([]);
	const known = listProjects(workstreams.data ?? []);
	const project = typedProject ?? suggestProject(workstreams.data, picks);
	const plan = { project, name, repos: picks };
	const command = planWorkstream(plan);

	const toggle = (repo: string) =>
		setPicks((current) =>
			current.includes(repo) ? current.filter((each) => each !== repo) : [...current, repo],
		);

	const pickMachine = (id: string) => {
		setMachine(id);
		setPicks([]);
		action.clear();
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();

		if (!command) {
			return;
		}

		const { ref } = command;

		finish({
			reply: await action.run(command),
			name: ref,
			open: () => run('made', { ref: refOn(machine, ref) }),
		});
	};

	return (
		<SideFrame label="New workstream">
			<form className="os-item os-form" onSubmit={(event) => void submit(event)}>
				<MachinePicker machines={machines} value={machine} onPick={pickMachine} />
				<fieldset className="os-field os-picks">
					<legend className="os-lbl">Repos</legend>
					{(repos.data ?? []).map((repo) => (
						<label key={repo.name} className="os-check">
							<input
								type="checkbox"
								checked={picks.includes(repo.name)}
								onChange={() => toggle(repo.name)}
							/>
							{repo.name}
						</label>
					))}
					{repos.data?.length === 0 && (
						<div className="os-btns">
							<span className="c-dim">No repos here yet.</span>
							<button type="button" className="btn sm" onClick={() => run('add_repo', { machine })}>
								Add a repo
							</button>
						</div>
					)}
				</fieldset>
				<label className="os-field">
					<span className="os-lbl">Name</span>
					<input
						autoComplete="off"
						autoCapitalize="off"
						spellCheck={false}
						placeholder="returns"
						value={name}
						onChange={(event) => setName(event.target.value)}
					/>
				</label>
				<label className="os-field">
					<span className="os-lbl">Project</span>
					<input
						list={PROJECTS_LIST}
						autoComplete="off"
						autoCapitalize="off"
						spellCheck={false}
						placeholder="store"
						value={project}
						onChange={(event) => setTypedProject(event.target.value)}
					/>
					{!project && <small className="c-dim">The group it is listed under</small>}
				</label>
				<datalist id={PROJECTS_LIST}>
					{known.map((each) => (
						<option key={each} value={each} />
					))}
				</datalist>
				<ResultLine reply={findRefusal(action.last, repos.reply, workstreams.reply)} />
				<small className="c-dim" role="status">
					{describeNewWorkstream(plan)}
				</small>
				<div className="os-btns">
					<button type="submit" className="btn sm primary" disabled={!command || action.isBusy}>
						{action.isBusy ? 'Creating…' : 'Create'}
					</button>
					<button type="button" className="btn sm ghost" onClick={close}>
						Cancel
					</button>
				</div>
			</form>
			<AskCrewRows
				head="Or ask Setup"
				asks={[
					`Make a workstream${describeWhere(machine, titleOf(machines, machine))} from the folder `,
				]}
			/>
		</SideFrame>
	);
};
