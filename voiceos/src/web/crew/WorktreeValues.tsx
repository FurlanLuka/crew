// A worktree's Environment, folded: the values set for this worktree (crew's overrides, which win over
// the project's own), the form that sets one, and what each server gets, as crew env reads it.
import { type FormEvent, useState } from 'react';
import { isOk, useCrew, useCrewAction } from './api.js';
import { ResultLine } from './common.js';
import { describeEnvSource } from './environment.js';
import type { CrewEnvRow, CrewMember, CrewProject } from './types.js';
import { describeOverride, readOverrides, toOverrideCommand } from './worktree.js';

// Crew sets values and wiring too, under an open card.
const POLL_MS = 5_000;

interface WorktreeEnvironmentProps {
	machine: string;
	worktreeRef: string;
	members: CrewMember[];
	projects: CrewProject[];
}

export const WorktreeEnvironment = ({
	machine,
	worktreeRef,
	members,
	projects,
}: WorktreeEnvironmentProps) => {
	const overrides = useCrew<unknown>(
		machine,
		{ type: 'ls_overrides', ref: worktreeRef },
		{ pollMs: POLL_MS },
	);
	const action = useCrewAction(machine);
	const [text, setText] = useState('');
	const [project, setProject] = useState('');
	const [isOpen, setIsOpen] = useState(false);
	const [envProject, setEnvProject] = useState<string | null>(null);
	const envFor = envProject ?? members[0]?.name ?? null;
	const env = useCrew<CrewEnvRow[]>(
		machine,
		isOpen && envFor ? { type: 'env', ref: worktreeRef, project: envFor } : null,
		{ pollMs: POLL_MS },
	);
	const lines = readOverrides(overrides.data).map((entry) =>
		describeOverride(entry.key, members, projects),
	);
	const command = toOverrideCommand({ ref: worktreeRef, text, project });

	// What each server gets follows a value set or removed here.
	const run = async (next: Parameters<typeof action.run>[0]) => {
		const reply = await action.run(next);

		overrides.refresh();
		env.refresh();

		return reply;
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();

		if (command && isOk(await run(command))) {
			setText('');
		}
	};

	return (
		<details className="fold" onToggle={(event) => setIsOpen(event.currentTarget.open)}>
			<summary>
				Environment
				{lines.length > 0 && <span className="m">{lines.length} set here</span>}
			</summary>
			<div className="fold-body">
				<p className="m">A value set here wins over the repo's own.</p>
				{lines.map((line) => {
					const said = [line.scope, line.instead].filter(Boolean).join(' · ');

					return (
						<div
							key={line.key}
							className="env-value"
							data-override={line.key}
							title={said ? `${line.name} · ${said}` : line.name}
						>
							<code>{line.name}</code>
							<span className="m">{said}</span>
							<button
								type="button"
								className="x"
								aria-label={`Remove ${line.key}`}
								onClick={() => void run({ type: 'rm_override', ref: worktreeRef, var: line.key })}
							>
								×
							</button>
						</div>
					);
				})}
				<form
					className="ov-add"
					aria-label="Set a value for this workstream"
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
					{members.length > 1 && (
						<select
							aria-label="Which repo"
							value={project}
							onChange={(event) => setProject(event.target.value)}
						>
							<option value="">every repo</option>
							{members.map((member) => (
								<option key={member.name} value={member.name}>
									{member.name}
								</option>
							))}
						</select>
					)}
					<button type="submit" className="btn sm" disabled={!command || action.isBusy}>
						Set value
					</button>
				</form>
				<ResultLine reply={action.last} />
				<div className="os-lbl">What each server gets</div>
				{members.length > 1 && (
					<div className="seg env-seg" role="tablist">
						{members.map((member) => (
							<button
								key={member.name}
								type="button"
								role="tab"
								aria-selected={member.name === envFor}
								onClick={() => setEnvProject(member.name)}
							>
								{member.name}
							</button>
						))}
					</div>
				)}
				<div className="env-rows">
					{env.data?.length === 0 && <div className="c-dim">Nothing from crew.</div>}
					{(env.data ?? []).map((entry) => (
						<div key={`${entry.var} ${entry.server}`}>
							<code>
								{entry.var}
								{entry.server ? ` (${entry.server})` : ''}
							</code>
							<span className={`src ${entry.source === 'override' ? 'here' : ''}`}>
								{describeEnvSource(entry)}
							</span>
						</div>
					))}
				</div>
			</div>
		</details>
	);
};
