// One session's details: its name, whether its Claude runs, and what stopped it.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { toSessionDetails } from './manage.js';
import { NameItem } from './NameItem.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { SessionDetailsData } from './tools/manage-tools.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

export const SessionDetailsCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<SessionDetailsData, { ref: string }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const guard = useTurnGuard();
	const fresh = useMemo(
		() =>
			overview.isLoaded && !overview.error
				? { details: toSessionDetails(overview, fields.ref) }
				: null,
		[overview, fields.ref],
	);
	const { details } = fresh ?? loaded;

	useLiveReport(fresh, report);

	if (!details) {
		return (
			<SideFrame label="Session details">
				<div className="os-item c-dim">This session is gone.</div>
			</SideFrame>
		);
	}

	const isActiveHeld = guard.isHeld('active');

	return (
		<SideFrame label="Session details">
			{details.crash !== null && (
				<div className="os-item bad">
					<div className="os-row">
						<b className="os-grow">Claude stopped</b>
						<button
							type="button"
							className="btn sm"
							disabled={details.isOffline || guard.isHeld('restart')}
							onClick={() => guard.hold('restart', () => run('restart'))}
						>
							Restart
						</button>
					</div>
					<small className="c-dim">{details.crash}</small>
				</div>
			)}
			{details.isOffline && (
				<div className="os-item">
					<div className="os-row">
						<b className="os-grow">{details.machine} is offline</b>
					</div>
					<small className="c-dim">
						{details.offlineDetail ?? 'It picks up again when the machine is back.'}
					</small>
				</div>
			)}
			<NameItem
				name={details.label}
				note={details.hasName ? details.ref : undefined}
				canClear={details.hasName}
				onSave={(name) => run('rename', { name })}
			/>
			<div className="os-item">
				<div className="os-row">
					<b className="os-grow">{details.isActive ? 'Active' : 'Not active'}</b>
					{!details.isActive && (
						<button type="button" className="btn ghost sm" onClick={() => run('open')}>
							Open
						</button>
					)}
					<button
						type="button"
						className="btn sm"
						disabled={isActiveHeld}
						onClick={() =>
							guard.hold('active', () => run(details.isActive ? 'deactivate' : 'activate'))
						}
					>
						{details.isActive ? 'Deactivate' : 'Activate'}
					</button>
				</div>
				<small className="c-dim">
					{details.isActive
						? 'Deactivating stops Claude. The conversation is kept.'
						: 'Activating starts Claude where the conversation left off.'}
				</small>
			</div>
			{details.isPlain && (
				<div className="os-item">
					<div className="os-row">
						<b className="os-grow">Remove</b>
						<button
							type="button"
							className="btn sm ghost"
							disabled={details.isOffline}
							onClick={() => run('remove')}
						>
							Remove…
						</button>
					</div>
					<small className="c-dim">Takes it out of crew. Its folder stays.</small>
				</div>
			)}
		</SideFrame>
	);
};
