// A new workstream: its project (one already here, or a new name), its name, and where it starts —
// the repos ticked (each its own copy or direct), another workstream's repos and overrides, or a
// folder with no repos. Its page follows crew's runners after, until every repo is checked out,
// installed and tried.
import { type FormEvent, useState } from 'react';
import { isOk, useCrew, useCrewAction } from '../crew/api.js';
import { PageHead, ResultLine, type SetupContext } from '../crew/common.js';
import { describeServer } from '../crew/derive.js';
import { readBases } from '../crew/readers.js';
import type { CrewProject, CrewWorkstream } from '../crew/types.js';
import {
	MODE_LABELS,
	type Mode,
	type StartFrom,
	describeBlocker,
	groupByProject,
	listProjectWorkstreams,
	planWorkstream,
	readWorkstreamName,
} from '../crew/workstreams.js';

interface NewWorkstreamProps {
	ctx: SetupContext;
	// Picked already: the project whose "+ new" opened this.
	project?: string;
	// "New like this": the workstream it starts from.
	like?: string;
}

const NEW_PROJECT = '';

const describeFrom = (from: StartFrom): string =>
	from.kind === 'like' ? `like:${from.ref}` : from.kind;

const readFrom = (value: string): StartFrom =>
	value.startsWith('like:')
		? { kind: 'like', ref: value.slice('like:'.length) }
		: value === 'folder'
			? { kind: 'folder' }
			: { kind: 'repos' };

export const NewWorkstream = ({ ctx, project: given, like }: NewWorkstreamProps) => {
	const workstreams = useCrew<CrewWorkstream[]>(ctx.machine, { type: 'ls_workstreams' });
	const repos = useCrew<CrewProject[]>(ctx.machine, { type: 'ls_projects' });
	const action = useCrewAction(ctx.machine);
	const source = like ? workstreams.data?.find((row) => row.ref === like) : undefined;
	const [picked, setPicked] = useState<string | null>(null);
	const [newProject, setNewProject] = useState('');
	const [name, setName] = useState('');
	const [picks, setPicks] = useState<Record<string, Mode>>({});
	const [from, setFrom] = useState<StartFrom>(
		like ? { kind: 'like', ref: like } : { kind: 'repos' },
	);
	const [dir, setDir] = useState('');
	const [title, setTitle] = useState('');
	const [isPull, setIsPull] = useState(true);
	const groups = groupByProject(listProjectWorkstreams(workstreams.data ?? []));
	const projectChoice = picked ?? given ?? like?.split('/')[0] ?? groups[0]?.project ?? NEW_PROJECT;
	const isNewProject = projectChoice === NEW_PROJECT;
	// The projects offered: those with a workstream here, and the one asked for while crew is read.
	const projectNames = [
		...new Set([...groups.map((group) => group.project), given ?? '', like?.split('/')[0] ?? '']),
	].filter(Boolean);
	const project = isNewProject ? newProject : projectChoice;
	const siblings = groups.find((group) => group.project === projectChoice)?.rows ?? [];
	// What "like" can start from: this project's workstreams with repos, and the one asked for.
	const likes = [...siblings, ...(source && !siblings.includes(source) ? [source] : [])].filter(
		(row) => row.repos.length > 0,
	);
	const bases = useCrew<unknown>(
		ctx.machine,
		isNewProject || !projectChoice ? null : { type: 'ls_bases', workspace: projectChoice },
	);
	const baseRows = readBases(bases.data);
	const params = { project, name, picks, from, dir, title, pull: isPull };
	const command = planWorkstream(params);
	const blocker = describeBlocker(params);
	const likeRepos =
		from.kind === 'like'
			? (workstreams.data?.find((row) => row.ref === from.ref)?.repos ?? [])
			: null;

	const toggle = (repo: string, isOn: boolean) => {
		const next = { ...picks };

		if (isOn) {
			next[repo] = 'worktree';
		} else {
			delete next[repo];
		}

		setPicks(next);
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();

		if (command && isOk(await action.run(command))) {
			ctx.go({ page: 'workstream', ref: `${project.trim()}/${name.trim()}` });
		}
	};

	return (
		<section className="page" aria-label="New workstream">
			<PageHead
				title="New workstream"
				lead="Pick the repos this line of work needs. Each gets its own branch and ports, every server is started once to check it, and its main session shows up in Chat."
			/>
			<form onSubmit={(event) => void submit(event)}>
				<div className="field-pair">
					<label className="field">
						<span>Project</span>
						<select
							value={projectChoice}
							onChange={(event) => {
								setPicked(event.target.value);

								if (from.kind === 'like') {
									setFrom({ kind: 'repos' });
								}
							}}
						>
							{projectNames.map((option) => (
								<option key={option} value={option}>
									{option}
								</option>
							))}
							<option value={NEW_PROJECT}>New project…</option>
						</select>
					</label>
					{isNewProject && (
						<label className="field">
							<span>New project</span>
							<input
								type="text"
								autoComplete="off"
								value={newProject}
								onChange={(event) => setNewProject(event.target.value)}
							/>
						</label>
					)}
					<label className="field">
						<span>Name</span>
						<input
							type="text"
							autoComplete="off"
							value={name}
							onChange={(event) => setName(event.target.value)}
						/>
					</label>
				</div>
				<p className="m">
					On {ctx.machineTitle} · {project.trim() || '<project>'}/{name.trim() || '<name>'}
					{from.kind === 'folder'
						? ' · no repos, Claude works in the folder'
						: ` · branches crew/${project.trim() || '<project>'}/${name.trim() || '<name>'}/<repo>`}
				</p>
				<div className="field">
					<span>Start from</span>
					<div className="opts" role="radiogroup" aria-label="Start from">
						{[
							{
								value: { kind: 'repos' } as StartFrom,
								label: 'Repos',
								sub: 'The repos ticked below, default settings',
							},
							...likes.map((row) => ({
								value: { kind: 'like', ref: row.ref } as StartFrom,
								label: `Like ${readWorkstreamName(row)}`,
								sub: 'Same repos and overrides, new branches',
							})),
							{
								value: { kind: 'folder' } as StartFrom,
								label: 'A folder',
								sub: 'No repos: Claude works in a folder you have',
							},
						].map((option) => {
							const value = describeFrom(option.value);
							const isOn = describeFrom(from) === value;

							return (
								<label key={value} className={`opt ${isOn ? 'sel' : ''}`}>
									<input
										type="radio"
										name="from"
										checked={isOn}
										onChange={() => setFrom(readFrom(value))}
									/>
									<span>
										<b>{option.label}</b>
										<small>{option.sub}</small>
									</span>
								</label>
							);
						})}
					</div>
				</div>
				{from.kind === 'folder' ? (
					<div className="field-pair">
						<label className="field">
							<span>Folder</span>
							<input
								type="text"
								autoComplete="off"
								placeholder="~/notes"
								value={dir}
								onChange={(event) => setDir(event.target.value)}
							/>
							<small>It must exist on {ctx.machineTitle}; crew never creates or removes it.</small>
						</label>
						<label className="field">
							<span>Title</span>
							<input
								type="text"
								autoComplete="off"
								placeholder="optional"
								value={title}
								onChange={(event) => setTitle(event.target.value)}
							/>
						</label>
					</div>
				) : (
					<div className="field">
						<span>Repos</span>
						<div className="picks">
							{repos.isLoading && !repos.data && (
								<div className="pick static">
									<span />
									<span className="m">Reading the repos…</span>
								</div>
							)}
							{(repos.data ?? []).map((repo) => {
								const fromLike = likeRepos?.find((member) => member.name === repo.name);
								const isOn = likeRepos ? Boolean(fromLike) : repo.name in picks;
								const base = baseRows.find((row) => row.project === repo.name);
								const servers = (repo.dev_servers ?? []).map(describeServer);

								return (
									<label key={repo.name} className="pick" data-repo={repo.name}>
										<input
											type="checkbox"
											checked={isOn}
											disabled={Boolean(likeRepos)}
											onChange={(event) => toggle(repo.name, event.target.checked)}
										/>
										<span className="sub">
											<b>{repo.name}</b>
											<span className="m">
												{[
													servers.length ? servers.join(' · ') : 'no dev server',
													base && !base.error
														? `base ${base.base}, ${base.behind ? `${base.behind} behind origin` : base.behind === 0 ? 'up to date' : 'not compared'}`
														: '',
												]
													.filter(Boolean)
													.join(' · ')}
											</span>
										</span>
										<select
											aria-label={`${repo.name} kind`}
											value={fromLike ? fromLike.mode : (picks[repo.name] ?? 'worktree')}
											disabled={!isOn || Boolean(likeRepos)}
											onChange={(event) =>
												setPicks({
													...picks,
													[repo.name]: event.target.value === 'direct' ? 'direct' : 'worktree',
												})
											}
										>
											<option value="worktree">{MODE_LABELS.worktree}</option>
											<option value="direct">{MODE_LABELS.direct}</option>
										</select>
									</label>
								);
							})}
						</div>
						<small>
							{likeRepos
								? 'The repos of the workstream it is like.'
								: 'own copy: its own branch and ports, the default · direct: your checkout as it is (one workstream at a time)'}
						</small>
					</div>
				)}
				<ResultLine reply={action.last && !isOk(action.last) ? action.last : null} />
				<div className="form-actions">
					<button type="submit" className="btn primary" disabled={!command || action.isBusy}>
						{action.isBusy ? 'Creating…' : 'Create workstream'}
					</button>
					<button
						type="button"
						className="btn ghost"
						onClick={() =>
							ctx.go(
								like ? { page: 'workstream', ref: like } : { page: 'board', tab: 'workstreams' },
							)
						}
					>
						Cancel
					</button>
					{from.kind !== 'folder' && (
						<label className="check-line">
							<input
								type="checkbox"
								checked={isPull}
								onChange={(event) => setIsPull(event.target.checked)}
							/>{' '}
							Pull the bases first
						</label>
					)}
					{blocker && <span className="m">{blocker}</span>}
				</div>
			</form>
		</section>
	);
};
