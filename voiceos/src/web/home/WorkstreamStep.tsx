// The first run's workstream step: its project and name, the repos it checks out, then the one
// command that makes it with its main session.
import { useState } from 'react';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import { isOk, useCrew, useCrewAction } from '../setup/api.js';
import { ResultLine } from '../setup/common.js';
import { TickRow, toggle } from '../setup/flow.js';
import type { CrewProject, CrewWorktree } from '../setup/types.js';
import { planFirstWorkstream } from './first-run.js';

interface WorkstreamStepProps {
	pool: CrewProject[];
	onBack: () => void;
	onCreated: (ref: string) => void;
}

export const WorkstreamStep = ({ pool, onBack, onCreated }: WorkstreamStepProps) => {
	const workstreams = useCrew<CrewWorktree[]>(LOCAL_MACHINE, { type: 'ls_workstreams' });
	const action = useCrewAction(LOCAL_MACHINE);
	const [projectName, setProjectName] = useState<string | null>(null);
	const [name, setName] = useState('main');
	const [unticked, setUnticked] = useState<string[]>([]);
	const project = (projectName ?? pool[0]?.name ?? '').trim();
	const workstream = name.trim();
	const ref = `${project || '<project>'}/${workstream || '<name>'}`;
	const repos = pool.map((repo) => repo.name).filter((each) => !unticked.includes(each));
	const exists = (workstreams.data ?? []).some((each) => each.ref === `${project}/${workstream}`);
	const commands = planFirstWorkstream({ project, workstream, repos, exists });

	const create = async () => {
		for (const command of commands) {
			if (!isOk(await action.run(command))) {
				return;
			}
		}

		onCreated(`${project}/${workstream}`);
	};

	return (
		<div className="fr-col">
			<h1>Make a workstream</h1>
			<p className="fr-lead">
				A workstream is one line of work: the repos it needs, its own checkout of each, and one main
				session. It sits under a project.
			</p>
			<div className="fr-group fr-pad">
				<label className="field">
					<span>Project</span>
					<input
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={projectName ?? pool[0]?.name ?? ''}
						onChange={(event) => setProjectName(event.target.value)}
					/>
				</label>
				<label className="field">
					<span>Workstream</span>
					<input
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={name}
						onChange={(event) => setName(event.target.value)}
					/>
					<small>
						{exists ? `${ref} exists already: pick another name.` : `your session: ${ref}`}
					</small>
				</label>
			</div>
			<div className="fr-group">
				{pool.map((repo) => (
					<TickRow
						key={repo.name}
						name={repo.name}
						sub={repo.path ?? ''}
						side="checkout"
						isOn={!unticked.includes(repo.name)}
						onToggle={() => setUnticked(toggle(unticked, repo.name))}
					/>
				))}
			</div>
			<ResultLine reply={action.last && !isOk(action.last) ? action.last : null} />
			<div className="fr-actions">
				<button type="button" className="btn ghost" onClick={onBack}>
					Back
				</button>
				<button
					type="button"
					className="btn primary"
					// Whether it exists decides what Create runs: never before crew's list is read.
					disabled={commands.length === 0 || workstreams.data === null || action.isBusy}
					onClick={() => void create()}
				>
					{action.isBusy ? 'Creating…' : `Create ${ref}`}
				</button>
			</div>
		</div>
	);
};
