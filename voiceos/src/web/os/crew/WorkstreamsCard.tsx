// Every workstream on every machine, by project, and how each is doing: a row opens its card beside.
import { useMemo } from 'react';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { TOOL } from '../../../shared/os-tools.js';
import {
	describeWorkstreams,
	groupWorkstreams,
	isAllRead,
	listUnread,
} from '../../crew/everywhere.js';
import type { CrewWorkstream } from '../../crew/types.js';
import { useCrewEverywhere } from '../../crew/use-crew-everywhere.js';
import { useOverview, usePane } from '../os-context.js';
import type { CrewPageData } from '../tools/crew-tools.js';
import { useLiveReport } from '../use-live-report.js';
import { AskCrewRows } from './AskCrewRows.js';
import { CrewList } from './CrewList.js';
import { markFailing } from './failing.js';
import { PageCard } from './PageCard.js';
import { useCrewMachines, useReachable } from './use-crew-machines.js';
import { useNamedRows } from './use-named-rows.js';

const POLL_MS = 5_000;

export const WorkstreamsCard = ({ report }: ToolViewProps<CrewPageData, object>) => {
	const { run, side, sideArgs } = usePane();
	const machines = useCrewMachines();
	const { workstreams } = useOverview();
	const reads = useCrewEverywhere<CrewWorkstream[]>(
		useReachable(machines),
		{ type: 'ls_workstreams' },
		{ pollMs: POLL_MS },
	);
	const groups = useMemo(
		() => markFailing(groupWorkstreams(reads, machines), workstreams),
		[reads, machines, workstreams],
	);

	useLiveReport(useNamedRows(groups, isAllRead(reads)), report);

	return (
		<PageCard
			sub={describeWorkstreams({ groups, reads })}
			add={{ label: 'New workstream', actionId: 'new' }}
			hint="Say “ask Setup to make a workstream for the search work”"
		>
			{isAllRead(reads) && groups.length === 0 && (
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
