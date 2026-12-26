// One session's details: its name, its group, whether its Claude runs, and what stopped it.
import type { ToolViewProps } from './workspace/define-tool.js';
import { type FormEvent, useMemo, useState } from 'react';
import { MAX_GROUP_NAME_LENGTH } from '../../shared/groups.js';
import { type SessionDetails, toSessionDetails } from './manage.js';
import { NameItem } from './NameItem.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { SessionDetailsData } from './tools/manage-tools.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

const NewGroupForm = ({
	others,
	onCancel,
}: {
	others: SessionDetails['others'];
	onCancel: () => void;
}) => {
	const { run } = usePane();
	const guard = useTurnGuard();
	const [name, setName] = useState('');
	const [other, setOther] = useState(others[0]?.ref ?? '');

	const create = (event: FormEvent) => {
		event.preventDefault();

		if (name.trim() && other) {
			guard.hold('new_group', () => run('new_group', { name: name.trim(), other }));
		}
	};

	return (
		<form className="os-form" onSubmit={create}>
			<label className="os-field">
				<span className="os-lbl">Name</span>
				<input
					// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
					autoFocus
					value={name}
					maxLength={MAX_GROUP_NAME_LENGTH}
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<label className="os-field">
				<span className="os-lbl">With</span>
				<select value={other} onChange={(event) => setOther(event.target.value)}>
					{others.map((each) => (
						<option key={each.ref} value={each.ref}>
							{each.label}
						</option>
					))}
				</select>
			</label>
			<div className="os-btns">
				<button
					type="submit"
					className="btn sm primary"
					disabled={!name.trim() || !other || guard.isHeld('new_group')}
				>
					Make group
				</button>
				<button type="button" className="btn sm ghost" onClick={onCancel}>
					Cancel
				</button>
			</div>
		</form>
	);
};

const GroupItem = ({ details }: { details: SessionDetails }) => {
	const { run } = usePane();
	const [isMaking, setIsMaking] = useState(false);
	const { group, groups, others } = details;

	// Making one put it there: the form is done.
	const [madeFrom, setMadeFrom] = useState(group?.id ?? null);

	if ((group?.id ?? null) !== madeFrom) {
		setMadeFrom(group?.id ?? null);
		setIsMaking(false);
	}

	return (
		<section className="os-item" aria-label="Group">
			<div className="os-row">
				<b className="os-grow">Group</b>
			</div>
			{details.isActive ? (
				<div className="os-tabs">
					{groups.map((each) => (
						<button
							key={each.id}
							type="button"
							className="os-tab"
							aria-pressed={each.id === group?.id}
							onClick={() => each.id !== group?.id && run(`join:${each.id}`)}
						>
							{each.name}
						</button>
					))}
					{groups.length > 0 && (
						<button
							type="button"
							className="os-tab"
							aria-pressed={!group}
							onClick={() => group && run('leave')}
						>
							None
						</button>
					)}
					{others.length > 0 && (
						<button
							type="button"
							className="os-tab"
							aria-expanded={isMaking}
							onClick={() => setIsMaking(!isMaking)}
						>
							New group…
						</button>
					)}
				</div>
			) : (
				<small className="c-dim">Only active sessions are grouped.</small>
			)}
			{details.isActive && others.length === 0 && (
				<small className="c-dim">A new group needs another active session that is in none.</small>
			)}
			{isMaking && <NewGroupForm others={others} onCancel={() => setIsMaking(false)} />}
		</section>
	);
};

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
			<GroupItem details={details} />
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
