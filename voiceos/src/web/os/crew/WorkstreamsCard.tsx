// Every workstream on every machine, by project, and how each is doing: a row opens its card beside.
import { useMemo } from 'react';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { TOOL } from '../../../shared/os-tools.js';
import { countOf } from '../../count.js';
import { countFailed, groupWorkstreams, listUnread } from '../../crew/everywhere.js';
import type { CrewWorkstream } from '../../crew/types.js';
import { useCrewEverywhere } from '../../crew/use-crew-everywhere.js';
import { usePane } from '../os-context.js';
import type { CrewPageData } from '../tools/crew-tools.js';
import { useLiveReport } from '../use-live-report.js';
import { AskCrewRows } from './AskCrewRows.js';
import { CrewList } from './CrewList.js';
import { PageCard } from './PageCard.js';
import { useCrewMachines, useReachable } from './use-crew-machines.js';
import { useNamedRows } from './use-named-rows.js';

const POLL_MS = 5_000;

const describeSub = (total: number, failed: number, isRead: boolean): string => {
	if (!isRead) {
		return 'Reading…';
	}

	if (total === 0) {
		return 'A set of repos to work in, with its own branches and dev servers';
	}

	return failed > 0 ? `${countOf(failed, 'needs', 'need')} a look` : 'All fine';
};

export const WorkstreamsCard = ({ report }: ToolViewProps<CrewPageData, object>) => {
	const { run, side, sideArgs } = usePane();
	const machines = useCrewMachines();
	const { reads } = useCrewEverywhere<CrewWorkstream[]>(
		useReachable(machines),
		{ type: 'ls_workstreams' },
		{ pollMs: POLL_MS },
	);
	const groups = useMemo(() => groupWorkstreams(reads, machines), [reads, machines]);
	const isRead = reads.every((read) => read.reply !== null);
	const total = groups.flatMap((group) => group.rows).length;

	useLiveReport(useNamedRows(groups), report);

	return (
		<PageCard
			sub={describeSub(total, countFailed(groups), isRead)}
			add={{ label: 'New workstream', actionId: 'new' }}
			hint="Say “ask Crew to make a workstream for the search work”"
		>
			{isRead && total === 0 && (
				<div className="os-empty">
					<p>No workstreams yet.</p>
					<AskCrewRows asks={['Make a workstream with ']} />
				</div>
			)}
			<CrewList
				groups={groups}
				unread={listUnread(reads, machines)}
				isOn={(id) => side === TOOL.workstream && sideArgs.ref === id}
				onOpen={(row) => run('open', { ref: row.id })}
			/>
		</PageCard>
	);
};
