// One workstream: its name and state, Open in Chat, New like this, Rename and Remove; its
// repos (each removable, with what that costs said first, and one more added from the pool), its
// servers card (ServersCard.tsx: actions, verify and installs followed in place, each server's log)
// and its Environment card. A folder workstream has its folder where the repos would be.
import { useState } from 'react';
import { refOn } from '../../shared/machine-ref.js';
import { isOk, useCrew, useCrewAction } from '../crew/api.js';
import {
	Confirm,
	LoadingRow,
	PageHead,
	ResultLine,
	type SetupContext,
	describeSize,
} from '../crew/common.js';
import { ServersCard } from '../crew/WorkstreamServersCard.js';
import type {
	CrewDryRun,
	CrewMember,
	CrewProject,
	CrewWorkstream,
	CrewWorktree,
} from '../crew/types.js';
import { WorktreeEnvironment } from '../crew/WorktreeValues.js';
import {
	MODE_LABELS,
	type Mode,
	describeWorkstreamTags,
	isFolder,
	readMode,
	readWorkstreamName,
	toWorktreeRow,
} from '../crew/workstreams.js';
import { countOf } from '../count.js';

interface WorkstreamPageProps {
	ctx: SetupContext;
	workstreamRef: string;
}

const POLL_MS = 4000;

interface RepoRowsProps {
	ctx: SetupContext;
	row: CrewWorkstream;
	members: CrewMember[];
	pool: CrewProject[];
	onChanged: () => void;
}

// Its repos, each with where it is checked out; one taken out only after its dry run says what goes.
const RepoRows = ({ ctx, row, members, pool, onChanged }: RepoRowsProps) => {
	const action = useCrewAction(ctx.machine);
	const [removing, setRemoving] = useState<string | null>(null);
	const [adding, setAdding] = useState('');
	const [mode, setMode] = useState<Mode>('worktree');
	const others = pool.filter((repo) => !row.repos.some((member) => member.name === repo.name));

	const add = async () => {
		if (
			adding &&
			isOk(
				await action.run({
					type: 'add_repo',
					ref: row.ref,
					repos: [adding],
					...(mode === 'direct' ? { direct: true } : {}),
				}),
			)
		) {
			setAdding('');
			onChanged();
		}
	};

	return (
		<>
			<div className="box repo-rows">
				{row.repos.map((repo) => {
					const member = members.find((candidate) => candidate.name === repo.name);

					return (
						<div key={repo.name} className="box-row repo-row" data-repo={repo.name}>
							<b>{repo.name}</b>
							<span className="m" title={member?.path}>
								{readMode(repo.mode) === 'direct'
									? (member?.path ?? 'your checkout')
									: `crew/${row.ref}/${repo.name}`}
							</span>
							<span className="tag">{MODE_LABELS[readMode(repo.mode)]}</span>
							<button
								type="button"
								className="btn sm ghost"
								aria-label={`Remove ${repo.name} from ${row.ref}`}
								onClick={() => setRemoving(repo.name)}
							>
								Remove
							</button>
						</div>
					);
				})}
				{others.length > 0 && (
					<div className="box-row repo-row add">
						<select
							className="sel"
							aria-label="Repo to add"
							value={adding}
							onChange={(event) => setAdding(event.target.value)}
						>
							<option value="">Add a repo to this workstream…</option>
							{others.map((repo) => (
								<option key={repo.name} value={repo.name}>
									{repo.name}
								</option>
							))}
						</select>
						<span />
						<select
							className="sel"
							aria-label="How it is held"
							value={mode}
							disabled={!adding}
							onChange={(event) => setMode(readMode(event.target.value))}
						>
							<option value="worktree">{MODE_LABELS.worktree}</option>
							<option value="direct">{MODE_LABELS.direct}</option>
						</select>
						<button
							type="button"
							className="btn sm"
							disabled={!adding || action.isBusy}
							onClick={() => void add()}
						>
							{action.isBusy ? 'Adding…' : 'Add'}
						</button>
					</div>
				)}
			</div>
			<ResultLine reply={action.last && !isOk(action.last) ? action.last : null} />
			{removing && (
				<Confirm
					key={removing}
					title={`Take ${removing} out of ${row.ref}?`}
					why={
						<p className="fail-why">
							Its checkout goes to the trash and crew's branch is deleted; commits not on the base
							stay in git's reflog. A direct repo's checkout is left alone.
						</p>
					}
					command={{ type: 'rm_repo', ref: row.ref, repo: removing, confirm: true }}
					dryRun={{ type: 'rm_repo_dry_run', ref: row.ref, repo: removing }}
					machine={ctx.machine}
					actionLabel="Take it out"
					run={action.run}
					onCancel={() => setRemoving(null)}
					onDone={() => {
						setRemoving(null);
						onChanged();
					}}
				/>
			)}
		</>
	);
};

export const WorkstreamPage = ({ ctx, workstreamRef }: WorkstreamPageProps) => {
	const [project = ''] = workstreamRef.split('/');
	const workstreams = useCrew<CrewWorkstream[]>(
		ctx.machine,
		{ type: 'ls_workstreams', project },
		{ pollMs: POLL_MS },
	);
	// Its size walks every checkout, so it comes once, later.
	const sizes = useCrew<CrewWorktree[]>(ctx.machine, {
		type: 'ls_worktrees',
		workspace: project,
		size: true,
	});
	const members = useCrew<CrewMember[]>(ctx.machine, { type: 'show', ref: workstreamRef });
	const pool = useCrew<CrewProject[]>(ctx.machine, { type: 'ls_projects' });
	const row = workstreams.data?.find((candidate) => candidate.ref === workstreamRef);
	const size = sizes.data?.find((candidate) => candidate.ref === workstreamRef)?.size_bytes;
	const action = useCrewAction(ctx.machine);
	const [isRemoving, setIsRemoving] = useState(false);
	const removal = useCrew<CrewDryRun>(
		ctx.machine,
		isRemoving ? { type: 'rm_workstream_dry_run', ref: workstreamRef } : null,
	);
	const isLast = removal.data?.last === true;
	const memberRows = members.data ?? [];
	const projects = pool.data ?? [];

	const refresh = () => {
		workstreams.refresh();
		members.refresh();
	};

	if (workstreams.data && !row) {
		return (
			<section className="page">
				<PageHead
					title={workstreamRef}
					lead={`No workstream ${workstreamRef} on ${ctx.machineTitle}.`}
				/>
			</section>
		);
	}

	const name = row ? readWorkstreamName(row) : (workstreamRef.split('/')[1] ?? workstreamRef);
	const tags = row ? describeWorkstreamTags(row, projects) : [];
	const isFolderRow = row ? isFolder(row) : false;

	return (
		<section className="page" aria-label={`Workstream ${workstreamRef}`}>
			<PageHead
				title={name}
				titleActions={tags.map((tag) => (
					<span key={tag.text} className={`tag ${tag.tone}`}>
						{tag.text}
					</span>
				))}
				lead={[
					`In ${project}, on ${ctx.machineTitle}`,
					row ? (isFolderRow ? `a folder, ${row.path}` : countOf(row.repos.length, 'repo')) : '',
					size ? `${describeSize(size)} on disk` : '',
				]
					.filter(Boolean)
					.join(' · ')}
			/>
			<div className="row-actions ws-actions">
				<button
					type="button"
					className="btn primary"
					onClick={() => ctx.openChat(refOn(ctx.machine, workstreamRef))}
				>
					Open in Chat
				</button>
				{!isFolderRow && (
					<button
						type="button"
						className="btn"
						onClick={() => ctx.go({ page: 'duplicate', ref: workstreamRef })}
					>
						New like this
					</button>
				)}
				<button
					type="button"
					className="btn"
					onClick={() => ctx.go({ page: 'rename', ref: workstreamRef })}
				>
					Rename
				</button>
				<span className="grow" />
				<button type="button" className="btn danger" onClick={() => setIsRemoving(true)}>
					Remove
				</button>
			</div>
			{isRemoving && (
				<Confirm
					key={isLast ? 'last' : 'one'}
					title={
						isLast
							? `Remove ${workstreamRef} and the ${project} project?`
							: `Remove ${workstreamRef}?`
					}
					why={
						<p className="fail-why">
							{isLast ? `It is ${project}'s last workstream, so the project goes with it. ` : ''}
							{isFolderRow
								? 'Its folder is left alone. '
								: "Its checkouts go to the trash and crew's branches are deleted; commits not on the base stay in git's reflog. "}
							Its servers stop first, and its open tasks are closed.
						</p>
					}
					command={{ type: 'rm_workstream', ref: workstreamRef, confirm: true }}
					cost={removal}
					machine={ctx.machine}
					actionLabel="Remove workstream"
					run={action.run}
					onCancel={() => setIsRemoving(false)}
					onDone={() => ctx.go({ page: 'board', tab: 'workstreams' })}
				/>
			)}
			{row && isFolderRow ? (
				<>
					<div className="label">Folder</div>
					<dl className="facts">
						<dt>Claude works in</dt>
						<dd>{row.path}</dd>
					</dl>
				</>
			) : (
				<>
					<div className="label">Repos</div>
					{row ? (
						<RepoRows
							ctx={ctx}
							row={row}
							members={memberRows}
							pool={projects}
							onChanged={refresh}
						/>
					) : (
						<LoadingRow text="Reading the workstream…" />
					)}
					<div className="label">Dev servers</div>
					{row ? (
						<ServersCard
							ctx={ctx}
							worktreeRef={workstreamRef}
							row={toWorktreeRow(row)}
							members={memberRows}
							projects={projects}
							onChanged={refresh}
						/>
					) : (
						<LoadingRow text="Reading its servers…" />
					)}
					<WorktreeEnvironment
						ctx={ctx}
						worktreeRef={workstreamRef}
						members={memberRows}
						projects={projects}
					/>
				</>
			)}
		</section>
	);
};
