// A machine's board: the Setup with Claude card, the problems strip, then one table — every
// workstream, grouped by project (its repos, its state), or every repo (install, dev servers, the
// workstreams it is in, its check).
import { useEffect, useRef } from 'react';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import type { BoardTab } from '../router.js';
import { describeRefusal, useCrew } from '../crew/api.js';
import { type SetupContext, followRow } from '../crew/common.js';
import {
	type Problem,
	decideFirstRun,
	decideOnboarding,
	describeServer,
	listProblems,
	readCheck,
	summarizeList,
} from '../crew/derive.js';
import { ClaudeCard } from './ClaudeCard.js';
import { EmptyBoard } from './EmptyBoard.js';
import { WorkstreamsTable } from './WorkstreamsTable.js';
import type { CrewCheckStatus, CrewProject, CrewWorkstream, CrewWorktree } from '../crew/types.js';
import { countOf } from '../count.js';
import {
	describeBoardLead,
	listProjectWorkstreams,
	listWorkstreamsOf,
	toProblemRows,
} from '../crew/workstreams.js';

interface BoardProps {
	ctx: SetupContext;
	tab: BoardTab;
	// This Mac has no worktree yet: the first run, on Home, takes over.
	onFirstRun: () => void;
}

const BOARD_POLL_MS = 5000;

export const ProblemsStrip = ({ ctx, problems }: { ctx: SetupContext; problems: Problem[] }) => {
	if (problems.length === 0) {
		return null;
	}

	return (
		<div className="problems">
			{problems.map((problem) => (
				<div key={problem.key} className="problem">
					<span className="dot ask" />
					<b>{problem.name}</b>
					<span>{problem.what}</span>
					<span className="problem-actions">
						<button type="button" className="btn sm" onClick={() => ctx.go(problem.fix)}>
							Fix
						</button>
						<button
							type="button"
							className="btn sm"
							onClick={() =>
								ctx.askClaude(
									problem.ask,
									problem.fix.page === 'workstream' ? problem.fix.ref : undefined,
								)
							}
						>
							Fix with Claude
						</button>
					</span>
				</div>
			))}
		</div>
	);
};

// Shown before "+N" in a cell: what fits one line beside the other columns.
const SERVERS_SHOWN = 2;
const WORKSTREAMS_SHOWN = 1;

interface CheckCellProps {
	ctx: SetupContext;
	project: string;
	worktrees: CrewWorktree[];
}

// One element, so the row stays one line: ready, checking, a failed check (its stage in the
// title), or the button that runs the first check.
const CheckCell = ({ ctx, project, worktrees }: CheckCellProps) => {
	const check = useCrew<CrewCheckStatus>(ctx.machine, {
		type: 'check_status',
		project,
	});
	const { state, failure } = readCheck(check.data, project, worktrees);

	if (state === 'passed') {
		return <span className="chip ok">ready</span>;
	}

	if (state === 'running') {
		return <span className="chip run">checking</span>;
	}

	if (state === 'failed') {
		return (
			<button
				type="button"
				className="cell-fail"
				title={failure ? `failed at ${failure.stage}` : undefined}
				onClick={() => ctx.go({ page: 'repo', name: project })}
			>
				<span className="chip ask">check failed</span>
			</button>
		);
	}

	return check.data ? (
		<button
			type="button"
			className="btn sm ghost"
			title="Not checked yet: prove it reproduces from nothing"
			onClick={() => ctx.go({ page: 'check', name: project })}
		>
			Check
		</button>
	) : null;
};

export const Board = ({ ctx, tab, onFirstRun }: BoardProps) => {
	const projects = useCrew<CrewProject[]>(
		ctx.machine,
		{ type: 'ls_projects' },
		{ pollMs: BOARD_POLL_MS },
	);
	const worktrees = useCrew<CrewWorktree[]>(
		ctx.machine,
		{ type: 'ls_worktrees' },
		{ pollMs: BOARD_POLL_MS },
	);
	const workstreams = useCrew<CrewWorkstream[]>(
		ctx.machine,
		{ type: 'ls_workstreams' },
		{ pollMs: BOARD_POLL_MS },
	);
	// This Mac's board on a first run: the first run is Home. Decided once per visit, so a board
	// opened after the first run made its worktree stays.
	const hasDecided = useRef(false);
	const onboarding = decideOnboarding(
		ctx.state.onboarded,
		decideFirstRun(projects.data, worktrees.data),
	);

	useEffect(() => {
		if (hasDecided.current || !onboarding) {
			return;
		}

		hasDecided.current = true;

		if (ctx.machine === LOCAL_MACHINE && onboarding.show) {
			onFirstRun();
		}
	}, [onboarding, ctx.machine]);

	const projectRows = projects.data ?? [];
	const worktreeRows = worktrees.data ?? [];
	const workstreamRows = listProjectWorkstreams(workstreams.data ?? []);
	const problems = listProblems(toProblemRows(workstreamRows, worktreeRows));
	const isProjects = tab === 'repos';
	const failure =
		[workstreams.reply, projects.reply].find((reply) => reply && reply.code !== 0) ?? null;

	return (
		<section className="page" aria-label="Board">
			<div className="head-row">
				<div className="head-text">
					<h1>{ctx.machineTitle}</h1>
					<p className="lead">
						{workstreams.data
							? describeBoardLead(workstreamRows, problems.length)
							: 'Reading crew…'}
					</p>
				</div>
			</div>
			<div className="toolbar">
				<div className="seg" role="tablist">
					<button
						type="button"
						role="tab"
						aria-selected={!isProjects}
						onClick={() => ctx.go({ page: 'board', tab: 'workstreams' }, { replace: true })}
					>
						Workstreams
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={isProjects}
						onClick={() => ctx.go({ page: 'board', tab: 'repos' }, { replace: true })}
					>
						Repos
					</button>
				</div>
				<button
					type="button"
					className="btn primary board-add"
					onClick={() => ctx.go(isProjects ? { page: 'repo-new' } : { page: 'workstream-new' })}
				>
					{isProjects ? 'Add repo' : 'New workstream'}
				</button>
				<span className="m status">
					{isProjects
						? `${countOf(projectRows.length, 'repo')} on ${ctx.machineTitle}`
						: `${countOf(workstreamRows.length, 'workstream')} on ${ctx.machineTitle}`}
				</span>
			</div>
			<p className="tab-note">
				{isProjects
					? 'The repos crew knows on this machine: how each installs and which dev servers it runs. Set once, used by every workstream.'
					: 'Where you work. A workstream is one line of work: the repos it needs, each on its own branch and ports. A project is only the name they are grouped under.'}
			</p>
			<ClaudeCard
				ctx={ctx}
				worktrees={workstreamRows.map((row) => row.ref)}
				projects={projectRows.map((project) => project.name)}
			/>
			{failure && (
				<p className="result-line bad" role="alert">
					! {describeRefusal(failure)}
				</p>
			)}
			<ProblemsStrip ctx={ctx} problems={problems} />
			{isProjects ? (
				<div className="matrix-wrap">
					<table className="matrix projects">
						<colgroup>
							<col className="c-name" />
							<col className="c-install" />
							<col className="c-servers" />
							<col className="c-workstreams" />
							<col className="c-state" />
						</colgroup>
						<thead>
							<tr>
								<th>Repo</th>
								<th>Install</th>
								<th>Dev servers</th>
								<th>Workstreams</th>
								<th className="mh">State</th>
							</tr>
						</thead>
						<tbody>
							{projectRows.map((project) => {
								const servers = (project.dev_servers ?? []).map(describeServer);
								const memberOf = listWorkstreamsOf(workstreamRows, project.name);

								return (
									<tr
										key={project.name}
										className="row-link"
										data-project={project.name}
										onClick={followRow(() => ctx.go({ page: 'repo', name: project.name }))}
									>
										<td>
											<button
												type="button"
												className="rowname"
												title={project.name}
												onClick={() => ctx.go({ page: 'repo', name: project.name })}
											>
												<b>{project.name}</b>
											</button>
										</td>
										<td title={project.setup || undefined}>
											<code className="cellcode">{project.setup || '—'}</code>
										</td>
										<td className="m" title={servers.join(' · ') || undefined}>
											{servers.length ? summarizeList(servers, SERVERS_SHOWN) : '—'}
										</td>
										<td className="m" title={memberOf.join(', ') || undefined}>
											{memberOf.length ? summarizeList(memberOf, WORKSTREAMS_SHOWN) : '—'}
										</td>
										<td className="cell">
											<CheckCell ctx={ctx} project={project.name} worktrees={worktreeRows} />
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			) : workstreams.data && workstreamRows.length === 0 ? (
				<EmptyBoard ctx={ctx} />
			) : (
				<WorkstreamsTable ctx={ctx} workstreams={workstreamRows} projects={projectRows} />
			)}
		</section>
	);
};
