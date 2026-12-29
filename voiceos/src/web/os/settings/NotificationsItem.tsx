// This phone's notifications: on or off, or why it can't be notified and what to do about it.
import { useNotifications } from '../../push/use-notifications.js';

export const NotificationsItem = () => {
	const {
		state,
		obstacle,
		wantsFinished,
		hasFailed,
		isBusy,
		line,
		retry,
		turnOn,
		turnOff,
		setWantsFinished,
		sendTest,
	} = useNotifications(true);
	const isOn = state === 'on';

	return (
		<div className="os-item" data-notifications={state ?? ''}>
			<div className="os-row">
				<span className={`dot ${isOn ? 'good' : 'off'}`} />
				<b className="os-grow">Notifications</b>
			</div>
			<small className="c-dim">
				{isOn
					? 'crew tells this phone when a session needs you, even when crew is closed.'
					: 'Know when a session needs you, with crew closed and the phone locked.'}
			</small>
			{obstacle && <p>{obstacle}</p>}
			{isOn && (
				<label className="os-row">
					<input
						type="checkbox"
						checked={wantsFinished}
						disabled={isBusy}
						onChange={(event) => setWantsFinished(event.target.checked)}
					/>
					<span className="os-grow">Also when a session finishes</span>
				</label>
			)}
			{isOn && hasFailed && !line && (
				<small className="c-crit">
					The last notification didn't get through. Send a test to check.
				</small>
			)}
			{(isOn || state === 'off') && (
				<div className="os-btns">
					{isOn ? (
						<>
							<button type="button" className="btn sm" disabled={isBusy} onClick={sendTest}>
								Send a test
							</button>
							<button type="button" className="btn sm ghost" disabled={isBusy} onClick={turnOff}>
								Turn off
							</button>
						</>
					) : (
						<button type="button" className="btn sm primary" disabled={isBusy} onClick={turnOn}>
							{isBusy ? 'One moment…' : 'Turn on'}
						</button>
					)}
				</div>
			)}
			{line && <small role="status">{line}</small>}
			{line && state === null && (
				<div className="os-btns">
					<button type="button" className="btn sm" onClick={retry}>
						Try again
					</button>
				</div>
			)}
		</div>
	);
};
