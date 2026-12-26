// A new release of crew on this Mac: installed from here, and run once its server is restarted.
import { useEffect, useRef, useState } from 'react';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { findRefusal, isOk, useCrew, useCrewAction } from '../../crew/api.js';
import { ResultLine } from '../../crew/common.js';
import { describeUpdate, type UpdateCheck } from '../../crew/settings.js';
import { forgetUpdateCheck, keepUpdateCheck } from '../../crew/update-check.js';
import { useOsActions } from '../os-context.js';

const Installed = ({ version }: { version: string }) => {
	const restart = useCrewAction(LOCAL_MACHINE);
	const isRestarting = isOk(restart.last);

	return (
		<div className="os-item" role="status">
			<b>crew {version} is installed</b>
			<p>
				{isRestarting
					? "Restarting crew's server. This page reconnects by itself."
					: "crew's server keeps running the old one until you restart it. Your sessions carry on where they were."}
			</p>
			<ResultLine reply={isRestarting ? null : restart.last} />
			{!isRestarting && (
				<div className="os-btns">
					<button
						type="button"
						className="btn sm primary"
						disabled={restart.isBusy}
						onClick={() => void restart.run({ type: 'server_restart' })}
					>
						Restart crew's server
					</button>
				</div>
			)}
		</div>
	);
};

export const UpdateSettings = () => {
	const check = useCrew<UpdateCheck>(LOCAL_MACHINE, { type: 'update_check' });
	const action = useCrewAction(LOCAL_MACHINE);
	const [installed, setInstalled] = useState<string | null>(null);
	const { serverVersion } = useOsActions();
	const update = check.data ? describeUpdate(check.data, serverVersion) : null;
	// Once the server runs it, there is nothing left to restart.
	const hasStarted = installed !== null && installed === serverVersion;
	const waiting =
		(hasStarted ? null : installed) ?? (update?.kind === 'restart' ? update.installed : null);

	// An answer from before the server changed release says nothing of the one it runs now.
	const readFor = useRef(serverVersion);

	useEffect(() => {
		if (readFor.current === serverVersion) {
			return;
		}

		readFor.current = serverVersion;
		check.refresh();
	}, [serverVersion, check.refresh]);

	useEffect(() => {
		if (check.data) {
			keepUpdateCheck(check.data);
		}
	}, [check.data]);

	if (waiting) {
		return <Installed version={waiting} />;
	}

	if (update?.kind === 'available') {
		return (
			<div className="os-item">
				<b>crew {update.latest} is out</b>
				<p>You have {update.current}. Other machines are updated from here after.</p>
				<ResultLine reply={findRefusal(action.last)} />
				<div className="os-btns">
					<button
						type="button"
						className="btn sm primary"
						disabled={action.isBusy}
						onClick={async () => {
							if (isOk(await action.run({ type: 'update' }))) {
								setInstalled(update.latest);
								forgetUpdateCheck();
								check.refresh();
							}
						}}
					>
						{action.isBusy ? 'Updating…' : 'Update'}
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="os-item">
			<p role="status">
				{check.isLoading
					? 'Checking for a new release…'
					: update?.kind === 'line'
						? update.text
						: 'Could not check.'}
			</p>
			<ResultLine reply={findRefusal(check.reply)} />
			<div className="os-btns">
				<button type="button" className="btn sm" disabled={check.isLoading} onClick={check.refresh}>
					Check again
				</button>
			</div>
		</div>
	);
};
