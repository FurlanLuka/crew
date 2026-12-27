// Every repo crew knows, per machine, with the dev servers it recorded: a row opens its card beside.
import { useMemo } from 'react';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { TOOL } from '../../../shared/os-tools.js';
import { countOf } from '../../count.js';
import { countFailed, groupRepos, isAllRead, listUnread } from '../../crew/everywhere.js';
import type { CrewProject, CrewWorktree } from '../../crew/types.js';
import { useCrewEverywhere } from '../../crew/use-crew-everywhere.js';
import { usePane } from '../os-context.js';
import type { CrewPageData } from '../tools/crew-tools.js';
import { useLiveReport } from '../use-live-report.js';
import { AskCrewRows } from './AskCrewRows.js';
import { CrewList } from './CrewList.js';
import { PageCard } from './PageCard.js';
import { useCrewMachines, useReachable } from './use-crew-machines.js';
import { useNamedRows } from './use-named-rows.js';

const POLL_MS = 10_000;

export const ReposCard = ({ report }: ToolViewProps<CrewPageData, object>) => {
	const { run, side, sideArgs } = usePane();
	const machines = useCrewMachines();
	const reachable = useReachable(machines);
	const repos = useCrewEverywhere<CrewProject[]>(
		reachable,
		{ type: 'ls_projects' },
		{ pollMs: POLL_MS },
	);
	const worktrees = useCrewEverywhere<CrewWorktree[]>(
		reachable,
		{ type: 'ls_worktrees' },
		{ pollMs: POLL_MS },
	);
	const groups = useMemo(
		() => groupRepos({ repos, worktrees, machines }),
		[repos, worktrees, machines],
	);
	const isReading = repos.some((read) => read.reply === null);
	const failed = countFailed(groups);

	useLiveReport(useNamedRows(groups, isAllRead(repos)), report);

	return (
		<PageCard
			sub={
				failed > 0
					? `${countOf(failed, 'check')} failed`
					: 'What crew knows about each one: how it installs and runs'
			}
			add={{ label: 'Add a repo', actionId: 'new' }}
			hint="Say “ask Setup to check that signals still installs”"
		>
			{isReading && groups.length === 0 && <div className="os-empty">Reading…</div>}
			{isAllRead(repos) && groups.length === 0 && (
				<div className="os-empty">
					<p>No repos yet.</p>
					<AskCrewRows asks={['Find the repos on this Mac']} />
				</div>
			)}
			<CrewList
				groups={groups}
				unread={listUnread(repos, machines)}
				isOn={(id) => side === TOOL.repo && sideArgs.repo === id}
				onOpen={(row) => run('open', { repo: row.id })}
			/>
		</PageCard>
	);
};
