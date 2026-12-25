// One group: its name, its sessions, and what is done to all of them at once.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { countOf } from '../count.js';
import { MAX_GROUP_NAME_LENGTH } from '../../shared/groups.js';
import { toGroupDetails } from './manage.js';
import { NameItem } from './NameItem.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { GroupDetailsData } from './tools/manage-tools.js';
import { useLiveReport } from './use-live-report.js';

export const GroupCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<GroupDetailsData, { group: string }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const fresh = useMemo(
		() =>
			overview.isLoaded && !overview.error
				? { details: toGroupDetails(overview, fields.group) }
				: null,
		[overview, fields.group],
	);
	const { details } = fresh ?? loaded;

	useLiveReport(fresh, report);

	if (!details) {
		return (
			<SideFrame label="Group">
				<div className="os-item c-dim">This group is gone. Its sessions are still in the list.</div>
			</SideFrame>
		);
	}

	const { members, size } = details;
	const away = size - members.length;

	return (
		<SideFrame label="Group">
			<NameItem
				name={details.name}
				maxLength={MAX_GROUP_NAME_LENGTH}
				onSave={(name) => run('rename', { name })}
			/>
			{members.map((member) => (
				<div key={member.ref} className="os-item" data-ref={member.ref}>
					<div className="os-row">
						<b className="os-grow">{member.label}</b>
						<button
							type="button"
							className="btn sm"
							aria-label={`Take ${member.label} out`}
							onClick={() => run(`take_out:${member.ref}`)}
						>
							Take out
						</button>
					</div>
					<small className="c-dim">
						{member.machine} · {member.state}
					</small>
				</div>
			))}
			{away > 0 && (
				<small className="c-dim os-foot-note">
					{countOf(away, 'more is', 'more are')} on a machine out of reach.
				</small>
			)}
			<div className="os-btns">
				<button type="button" className="btn sm" onClick={() => run('deactivate_all')}>
					Deactivate {members.length === 2 ? 'both' : 'all'}
				</button>
				<button type="button" className="btn sm ghost" onClick={() => run('ungroup')}>
					Ungroup
				</button>
			</div>
		</SideFrame>
	);
};
