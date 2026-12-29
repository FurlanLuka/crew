// One workstream beside the big card, from its page or while Crew sets it up: its installs and dev
// servers live, its values (names only, never sent to a session), its session, and removing it. What
// else changes about it is asked of Crew.
import { useMemo, useState } from 'react';
import { machineOf, readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { ResultLine } from '../../crew/common.js';
import {
	describeRepos,
	isFolder,
	readWorkstreamName,
	toWorktreeRow,
} from '../../crew/workstreams.js';
import { WorkstreamServers } from '../../crew/WorkstreamServersCard.js';
import { WorktreeEnvironment } from '../../crew/WorktreeValues.js';
import { isLocalPage } from '../../opens-here.js';
import { machineTitle } from '../look.js';
import { useOsActions, useOverview, usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import type { WorkstreamPaneData } from '../tools/crew-tools.js';
import { useLiveReport } from '../use-live-report.js';
import { useTurnGuard } from '../use-turn-guard.js';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { AskCrewRows } from './AskCrewRows.js';
import { describeFixRequest, describeWhere, useAskCrew } from './ask-crew.js';
import { RemoveWorkstream } from './RemoveWorkstream.js';
import { useWorkstream } from './use-workstream.js';

export const WorkstreamCard = ({
	data,
	fields: { ref },
	report,
}: ToolViewProps<WorkstreamPaneData, { ref: string }>) => {
	const { run, close } = usePane();
	const { toast } = useOsActions();
	const { machines, sessions } = useOverview();
	const guard = useTurnGuard();
	const { send, fill, isAsked } = useAskCrew();
	const [isRemoving, setIsRemoving] = useState(false);
	const machine = readMachine(ref);
	const local = toLocalRef(ref);
	const title = machineTitle(machines, machineOf(ref));
	const { row, isGone, refusal, members, projects, areHeldRead, refresh } = useWorkstream(
		machine,
		local,
	);
	const name = row ? readWorkstreamName(row) : data.name;
	const where = describeWhere(machine, title);
	const isActive = sessions.some((session) => session.ref === ref && session.isActive);

	useLiveReport(
		useMemo(() => (row ? { name } : null), [row === null, name]),
		report,
	);

	if (isGone) {
		return (
			<SideFrame label={name}>
				<div className="os-item c-dim">There is no workstream {local} any more.</div>
			</SideFrame>
		);
	}

	return (
		<SideFrame
			label={name}
			title={name}
			sub={[row ? describeRepos(row) : '', title].filter(Boolean).join(' · ')}
		>
			{/* The question alone until it is answered; the rest waits as it was, a value half typed too. */}
			{row && isRemoving && (
				<RemoveWorkstream
					machine={machine}
					machineTitle={title}
					local={local}
					name={name}
					isFolder={isFolder(row)}
					onCancel={() => setIsRemoving(false)}
					onRemoved={() => {
						toast(`Removed ${name}`, 'good');
						close();
					}}
				/>
			)}
			<div className="ws-parts" hidden={isRemoving}>
				<ResultLine reply={refusal} />
				{!row && !refusal && <div className="os-item c-dim">Reading…</div>}
				{row && (
					<div className="os-btns">
						<button
							type="button"
							className="btn sm"
							disabled={guard.isHeld('session')}
							onClick={() => guard.hold('session', () => run(isActive ? 'session' : 'activate'))}
						>
							{isActive ? 'Open its session' : 'Activate its session'}
						</button>
					</div>
				)}
				{row && !isFolder(row) && (
					<>
						<WorkstreamServers
							key={ref}
							machine={machine}
							machineTitle={title}
							worktreeRef={local}
							row={toWorktreeRow(row)}
							members={members}
							projects={projects}
							isReading={!areHeldRead}
							isFixAsked={isAsked}
							onFix={(headline) =>
								void send(
									describeFixRequest({ ref: local, machine, machineTitle: title, headline }),
								)
							}
							onReach={() =>
								fill(
									`Let me open ${local}'s dev servers${where} from ${isLocalPage(location) ? 'this computer' : 'my other devices'}`,
								)
							}
							onChanged={refresh}
						/>
						<WorktreeEnvironment
							key={`${ref} values`}
							machine={machine}
							worktreeRef={local}
							members={members}
							projects={projects}
						/>
					</>
				)}
				{/* A fold holds what is changed now and then. A failure belongs in the servers card, never in one. */}
				{row && (
					<details className="fold" key={`${ref} change`}>
						<summary>Change or remove</summary>
						<div className="fold-body">
							<AskCrewRows
								asks={
									isFolder(row)
										? [`Rename ${local}${where} to `]
										: [
												`Add another repo to ${local}${where}: `,
												`Make a workstream like ${local}${where}, called `,
												`Rename ${local}${where} to `,
											]
								}
							/>
							<div className="os-btns">
								<button type="button" className="btn sm" onClick={() => setIsRemoving(true)}>
									Remove…
								</button>
							</div>
						</div>
					</details>
				)}
			</div>
		</SideFrame>
	);
};
