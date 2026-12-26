// Backups: what crew kept of its records and binaries, one taken now, and a restore to one of them —
// its plan read first, said whole, and confirmed. A restore stops crew's server, so the page says
// that before and after: it goes quiet, then reconnects on the crew it went back to.
import { useState } from 'react';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { isOk, readCrewLine, useCrew, useCrewAction } from '../api.js';
import { ResultLine, formatAgo } from '../common.js';
import type { CrewBackup, CrewRestorePlan } from '../types.js';
import { describeBackup, describeRestorePlan } from './settings.js';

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
	const lines = plan.data ? describeRestorePlan(plan.data) : [];
	const version = plan.data?.version ?? backup.version;

	return (
		<div className="confirm" role="dialog" aria-label={`Restore ${backup.id}?`}>
			<b className="confirm-title">Go back to crew {version}?</b>
			<div className="fail">
				<p className="fail-why">
					Restoring stops crew's server and its dev servers, puts this backup back and starts crew{' '}
					{version} again. This page goes quiet while it does, then reconnects on the old version.
				</p>
				{plan.isLoading && <p className="m">Reading what the restore would do…</p>}
				{lines.length > 0 && (
					<ul className="cost">
						{lines.map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
				)}
				{plan.reply && !isOk(plan.reply) && <p className="m">{readCrewLine(plan.reply)}</p>}
			</div>
			<ResultLine reply={action.last && !isOk(action.last) ? action.last : null} />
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

export const BackupsSection = () => {
	const backups = useCrew<CrewBackup[]>(LOCAL_MACHINE, { type: 'ls_backups' });
	const action = useCrewAction(LOCAL_MACHINE);
	const [restoring, setRestoring] = useState<CrewBackup | null>(null);
	const [started, setStarted] = useState<CrewBackup | null>(null);
	const rows = backups.data ?? [];

	return (
		<section className="cfg-sec" aria-label="Backups">
			<div className="cfg-h">
				<span className="label">Backups</span>
				<span className="m">crew's records and its binaries, never your checkouts</span>
			</div>
			{started ? (
				<p className="result-line ok" role="status">
					✓ Restoring {started.id}. crew's server is stopping now; this page reconnects when crew{' '}
					{started.version} is back.
				</p>
			) : (
				<>
					<div className="box flat">
						{rows.map((backup) => (
							<div key={backup.id} className="box-row" data-backup={backup.id}>
								<span className="dot ring" />
								<span className="sub">
									<b title={backup.id}>{formatAgo(backup.at) || backup.at}</b>
									<span className="m">{describeBackup(backup)}</span>
								</span>
								<button
									type="button"
									className="btn sm"
									disabled={restoring !== null}
									onClick={() => setRestoring(backup)}
								>
									Restore…
								</button>
							</div>
						))}
						{backups.data && rows.length === 0 && (
							<div className="box-row">
								<span className="dot ring" />
								<span className="sub">
									<span className="m">
										No backups yet. crew takes one before every update that changes its records.
									</span>
								</span>
							</div>
						)}
					</div>
					{restoring && (
						<RestoreConfirm
							key={restoring.id}
							backup={restoring}
							onCancel={() => setRestoring(null)}
							onStarted={() => {
								setStarted(restoring);
								setRestoring(null);
							}}
						/>
					)}
					<ResultLine reply={action.last} okText="Backed up." />
					<div className="row-actions">
						<button
							type="button"
							className="btn sm"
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
				</>
			)}
		</section>
	);
};
