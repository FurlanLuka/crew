// A request that named its session: the question before anything changes, or the ones it could mean.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { type ManageRequest, toManageAnswer } from './manage.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { type ManageData, questionOf } from './tools/manage-tools.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

export const ManageCard = ({ data: loaded, report }: ToolViewProps<ManageData, ManageRequest>) => {
	const overview = useOverview();
	const { run } = usePane();
	const guard = useTurnGuard();
	const { request } = loaded;
	const fresh = useMemo(
		() =>
			overview.isLoaded && !overview.error
				? { request, answer: toManageAnswer(overview, request) }
				: null,
		[overview, request],
	);
	const data = fresh ?? loaded;
	const { matches, problem } = data.answer;

	useLiveReport(fresh, report);

	if (problem) {
		return (
			<SideFrame label="Question">
				<div className="os-item c-dim">{problem}</div>
			</SideFrame>
		);
	}

	return (
		<SideFrame label="Question">
			<div className="os-item">
				<b>{questionOf(request, data.answer)}</b>
			</div>
			{matches.length > 1 ? (
				matches.map((match) => (
					<button
						key={match.ref}
						type="button"
						className="os-row-btn"
						data-ref={match.ref}
						disabled={guard.isHeld(match.ref)}
						onClick={() => guard.hold(match.ref, () => run(`pick:${match.ref}`))}
					>
						<span className={`dot ${match.tone}`} />
						<span className="os-row-text">
							<b>{match.label}</b>
							<small>{match.machine}</small>
						</span>
						<span className={`os-row-state tone-${match.tone}`}>{match.state}</span>
					</button>
				))
			) : (
				<div className="os-btns">
					<button type="button" className="btn sm ghost" onClick={() => run('keep')}>
						Cancel
					</button>
					<button
						type="button"
						className="btn sm primary"
						disabled={guard.isHeld('do_it')}
						onClick={() => guard.hold('do_it', () => run('do_it'))}
					>
						Yes
					</button>
				</div>
			)}
		</SideFrame>
	);
};
