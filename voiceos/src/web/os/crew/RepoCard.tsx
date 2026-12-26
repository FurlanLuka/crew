// One repo beside the big card: what crew recorded about it, and its check, followed here. Working out
// how it installs and runs, and changing that, is asked of Crew.
import { useMemo, useState } from 'react';
import { machineOf, readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { findRefusal, useCrew } from '../../crew/api.js';
import { FailBlock, formatAgo, ResultLine } from '../../crew/common.js';
import { describeIssue, describeStages, readCheck } from '../../crew/derive.js';
import { LogPane } from '../../crew/LogPane.js';
import { listProgressLines, ProgressBox } from '../../crew/progress.js';
import { isRepoSetUp, listRepoFacts } from '../../crew/repo-facts.js';
import type { CrewProject, CrewWorkstream, CrewWorktree } from '../../crew/types.js';
import { type RepoCheck, useRepoCheck } from '../../crew/use-repo-check.js';
import { listWorkstreamsOf } from '../../crew/workstreams.js';
import { machineTitle } from '../look.js';
import { useOverview } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import type { RepoPaneData } from '../tools/crew-tools.js';
import { useLiveReport } from '../use-live-report.js';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { AskCrewRows } from './AskCrewRows.js';
import { RepoValue } from './RepoValue.js';
import { describeRepoFix, describeRepoSetUp, describeWhere, useAskCrew } from './ask-crew.js';

// The most crew gives of one log.
const FULL_LOG_LINES = 1000;

interface CheckSectionProps {
	machine: string;
	project: CrewProject;
	kept: CrewWorktree[];
	check: RepoCheck;
	// Crew was just asked, for either.
	isAsked: boolean;
	onSetUp: () => void;
	onFix: (headline: string) => void;
}

const CheckSection = ({
	machine,
	project,
	kept,
	check,
	isAsked,
	onSetUp,
	onFix,
}: CheckSectionProps) => {
	const [isLogOpen, setIsLogOpen] = useState(false);
	const view = readCheck(check.last, project.name, kept);
	const isFailed = !check.isBusy && view.state === 'failed';
	const isNew = !isRepoSetUp(project) && view.state === 'none' && !check.isBusy;
	const isUnchecked = view.state === 'none' && !check.isBusy;
	const headline = view.failure ? describeIssue(view.failure) : 'it did not finish';

	return (
		<>
			{(check.isBusy || check.run) && (
				<ProgressBox lines={listProgressLines(check.run)} empty="Starting the check…" />
			)}
			{!check.isBusy && view.state === 'passed' && (
				<div className="os-item" role="status">
					<div className="os-row">
						<span className="dot good" />
						<b className="os-grow">Installs and runs</b>
						<span className="c-dim">{formatAgo(view.at ?? undefined)}</span>
					</div>
				</div>
			)}
			{isUnchecked && !isNew && <p className="c-dim">Not checked yet</p>}
			{isFailed && (
				<FailBlock
					title={`${project.name}'s check failed`}
					when={formatAgo(view.at ?? undefined)}
					steps={view.failure ? describeStages(view.failure.stage) : []}
					{...(view.failure?.detail ? { log: view.failure.detail } : {})}
					why={`${headline}. Its workstreams are left as they are.`}
				>
					<button
						type="button"
						className="btn sm"
						disabled={isAsked}
						onClick={() => onFix(headline)}
					>
						{isAsked ? 'Asked Crew' : 'Ask Crew to fix it'}
					</button>
					{!isLogOpen && (
						<button type="button" className="btn sm ghost" onClick={() => setIsLogOpen(true)}>
							Full log
						</button>
					)}
				</FailBlock>
			)}
			{isFailed && isLogOpen && (
				<LogPane
					machine={machine}
					command={{
						type: 'setup_logs',
						ref: `check/${project.name}`,
						project: project.name,
						lines: FULL_LOG_LINES,
					}}
					isOver
					title={`${project.name}'s check`}
					onClose={() => setIsLogOpen(false)}
				/>
			)}
			{check.refusal && <p className="result-line bad">! {check.refusal}</p>}
			<div className="os-btns">
				{isNew && (
					<button type="button" className="btn sm primary" disabled={isAsked} onClick={onSetUp}>
						{isAsked ? 'Asked Crew' : 'Ask Crew to set it up'}
					</button>
				)}
				<button
					type="button"
					className={`btn sm ${isNew ? 'ghost' : ''}`}
					disabled={check.isBusy}
					onClick={check.start}
				>
					{check.isBusy
						? 'Checking…'
						: isFailed
							? 'Check again'
							: isUnchecked
								? 'Check it installs'
								: 'Check it still installs'}
				</button>
			</div>
		</>
	);
};

export const RepoCard = ({
	data,
	fields: { repo },
	report,
}: ToolViewProps<RepoPaneData, { repo: string }>) => {
	const { machines } = useOverview();
	const { send, isAsked } = useAskCrew();
	const machine = readMachine(repo);
	const name = toLocalRef(repo);
	const title = machineTitle(machines, machineOf(repo));
	const where = describeWhere(machine, title);
	const pool = useCrew<CrewProject[]>(machine, { type: 'ls_projects' }, { pollMs: 5_000 });
	const workstreams = useCrew<CrewWorkstream[]>(
		machine,
		{ type: 'ls_workstreams' },
		{ pollMs: 5_000 },
	);
	const worktrees = useCrew<CrewWorktree[]>(machine, { type: 'ls_worktrees' }, { pollMs: 5_000 });
	const check = useRepoCheck(machine, name);
	const project = pool.data?.find((each) => each.name === name) ?? null;

	useLiveReport(
		useMemo(() => (project ? { name } : null), [project === null, name]),
		report,
	);

	return (
		<SideFrame label={data.name} title={name} sub={title}>
			<ResultLine reply={findRefusal(pool.reply)} />
			{!pool.reply && <div className="os-item c-dim">Reading…</div>}
			{pool.data && !project && (
				<div className="os-item c-dim">crew has no repo called {name} any more.</div>
			)}
			{project && (
				<>
					<div className="os-item">
						<dl className="os-facts">
							{listRepoFacts(project, listWorkstreamsOf(workstreams.data ?? [], name)).map(
								(fact) => (
									<div key={fact.key}>
										<dt>{fact.label}</dt>
										<dd className={fact.isDim ? 'c-dim' : undefined}>{fact.value}</dd>
									</div>
								),
							)}
						</dl>
					</div>
					<CheckSection
						machine={machine}
						project={project}
						kept={worktrees.data ?? []}
						check={check}
						isAsked={isAsked}
						onSetUp={() =>
							void send(describeRepoSetUp({ ref: name, machine, machineTitle: title }))
						}
						onFix={(headline) =>
							void send(describeRepoFix({ ref: name, machine, machineTitle: title, headline }))
						}
					/>
					<RepoValue machine={machine} name={name} onSet={pool.refresh} />
					<AskCrewRows
						asks={[
							`Change how ${name}${where} installs: `,
							`Add a dev server to ${name}${where}: `,
							`Remove ${name}${where} from crew`,
						]}
					/>
				</>
			)}
		</SideFrame>
	);
};
