// Backups: what crew kept of its records and binaries, one taken now, and a restore to one of them —
// its plan read first, said whole, and confirmed. A restore stops crew's server, so the page says
// that before and after: it goes quiet, then reconnects on the crew it went back to.
import { useRef, useState } from 'react';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { findRefusal, isOk, readCrewLine, useCrew, useCrewAction } from '../../crew/api.js';
import { formatAgo, ResultLine, useFocusOnOpen } from '../../crew/common.js';
import type { CrewBackup, CrewRestorePlan } from '../../crew/types.js';
import { describeBackup, describeRestorePlan } from '../../crew/settings.js';
import { useOsActions } from '../os-context.js';
import { FromTheMac } from './FromTheMac.js';

interface RestoreConfirmProps {
	backup: CrewBackup;
	onCancel: () => void;
	onStarted: () => void;
}

const RestoreConfirm = ({ backup, onCancel, onStarted }: RestoreConfirmProps) => {
	const plan = useCrew<CrewRestorePlan>(LOCAL_MACHINE, {
		type: 'restore_dry_run',
		backup: backup.id,
	});
	const action = useCrewAction(LOCAL_MACHINE);
	const box = useRef<HTMLDivElement>(null);
	const lines = plan.data ? describeRestorePlan(plan.data) : [];
	const version = plan.data?.version ?? backup.version;

	useFocusOnOpen(box);

	return (
		<div
			ref={box}
			className="confirm"
			role="dialog"
			tabIndex={-1}
			aria-label={`Restore ${backup.id}?`}
		>
			<b className="confirm-title">Go back to crew {version}?</b>
			<div className="fail">
				<p className="fail-why">
					Restoring stops crew's server and its dev servers, puts this backup back and starts crew{' '}
					{version} again. This page goes quiet while it does, then reconnects on the old version.
				</p>
				{plan.isLoading && <p className="c-dim">Reading what the restore would do…</p>}
				{lines.length > 0 && (
					<ul className="cost">
						{lines.map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
				)}
				{plan.reply && !isOk(plan.reply) && <p className="c-dim">{readCrewLine(plan.reply)}</p>}
			</div>
			<ResultLine reply={findRefusal(action.last)} />
			<div className="form-actions">
				<button
					type="button"
					className="btn danger"
					disabled={!plan.data || action.isBusy}
					onClick={async () => {
						if (isOk(await action.run({ type: 'restore', backup: backup.id, confirm: true }))) {
							onStarted();
						}
					}}
				>
					{action.isBusy ? 'Starting…' : 'Restore'}
				</button>
				<button type="button" className="btn ghost" onClick={onCancel}>
					Cancel
				</button>
			</div>
		</div>
	);
};

interface BackupRowProps {
	backup: CrewBackup;
	// Restored from the Mac alone.
	canRestore: boolean;
	onStarted: () => void;
}

const BackupRow = ({ backup, canRestore, onStarted }: BackupRowProps) => {
	const [isRestoring, setIsRestoring] = useState(false);

	if (isRestoring) {
		return (
			<RestoreConfirm
				backup={backup}
				onCancel={() => setIsRestoring(false)}
				onStarted={onStarted}
			/>
		);
	}

	return (
		<div className="os-item" data-backup={backup.id}>
			<div className="os-row">
				<b className="os-grow" title={backup.id}>
					{formatAgo(backup.at) || backup.at}
				</b>
				{canRestore && (
					<button type="button" className="btn sm" onClick={() => setIsRestoring(true)}>
						Restore…
					</button>
				)}
			</div>
			<small className="c-dim">{describeBackup(backup)}</small>
		</div>
	);
};

export const BackupSettings = () => {
	const { isPhoneKey } = useOsActions();
	const backups = useCrew<CrewBackup[]>(LOCAL_MACHINE, { type: 'ls_backups' });
	const action = useCrewAction(LOCAL_MACHINE);
	const [started, setStarted] = useState<CrewBackup | null>(null);
	const rows = backups.data ?? [];

	if (started) {
		return (
			<div className="os-item" role="status">
				<b>Restoring</b>
				<p>
					crew's server is stopping now. This page reconnects when crew {started.version} is back.
				</p>
			</div>
		);
	}

	return (
		<>
			<div className="os-btns">
				<button
					type="button"
					className="btn sm primary"
					disabled={action.isBusy}
					onClick={async () => {
						if (isOk(await action.run({ type: 'backup' }))) {
							backups.refresh();
						}
					}}
				>
					{action.isBusy ? 'Backing up…' : 'Back up now'}
				</button>
			</div>
			<ResultLine reply={action.last ?? (isOk(backups.reply) ? null : backups.reply)} />
			{rows.map((backup) => (
				<BackupRow
					key={backup.id}
					backup={backup}
					canRestore={!isPhoneKey}
					onStarted={() => setStarted(backup)}
				/>
			))}
			{backups.data && rows.length === 0 && (
				<div className="os-item c-dim">
					No backups yet. crew takes one before every update that changes its records.
				</div>
			)}
			{isPhoneKey ? (
				<FromTheMac what="Restoring one" command="crew restore" />
			) : (
				<div className="os-item">
					<p>If this page won't open, go back to one from a terminal:</p>
					<small className="os-mono">crew restore</small>
				</div>
			)}
		</>
	);
};
