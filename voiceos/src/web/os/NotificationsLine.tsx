// On the app saved to a phone, until they are on or it is waved away: one quiet line on Home that turns
// notifications on. Settings has the rest.
import { isStandalone } from './use-install.js';
import { useNotifications } from '../push/use-notifications.js';
import { useOsActions } from './os-context.js';
import { useDismissed } from './use-dismissed.js';

export const NotificationsLine = () => {
	const { isPhoneKey } = useOsActions();
	const [isDismissed, dismiss] = useDismissed('crew.notificationsHintDismissed');
	const { state, isBusy, line, turnOn } = useNotifications(
		isPhoneKey && !isDismissed && isStandalone(),
	);

	if (isDismissed || state !== 'off') {
		return null;
	}

	return (
		<div className="os-hint-line">
			<span>
				{line ?? 'Want to know when a session needs you?'}{' '}
				<button type="button" className="os-link" disabled={isBusy} onClick={turnOn}>
					Turn on notifications
				</button>
			</span>
			<button type="button" className="os-icon-btn sm" aria-label="Dismiss" onClick={dismiss}>
				✕
			</button>
		</div>
	);
};
