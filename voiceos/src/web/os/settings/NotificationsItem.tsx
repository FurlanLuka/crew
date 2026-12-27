// This phone's notifications: on or off, or why it can't be notified and what to do about it.
import { describeObstacle } from '../../push/notification-state.js';
import { readFacts } from '../../push/notifications.js';
import { useNotifications } from '../../push/use-notifications.js';

export const NotificationsItem = () => {
	const {
		state,
		wantsFinished,
		hasFailed,
		isBusy,
		line,
		turnOn,
		turnOff,
		setWantsFinished,
		sendTest,
	} = useNotifications(true);
	const isOn = state === 'on';
	const obstacle = state && describeObstacle(state, readFacts().platform);

	return (
		<div className="os-item" data-notifications={state ?? ''}>
			<div className="os-row">
				<span className={`dot ${isOn ? 'good' : 'off'}`} />
				<b className="os-grow">Notifications</b>
			</div>
			<small className="c-dim">
				{isOn
					? 'This phone is told when a session needs you, with crew closed too.'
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
				<small className="c-crit">The last notification didn't get through.</small>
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
		</div>
	);
};
