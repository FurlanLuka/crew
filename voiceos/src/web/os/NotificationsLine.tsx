// On the app saved to a phone, until they are turned on or off once, or it is waved away: one quiet line
// on Home that turns notifications on. Settings has the rest.
import { useState } from 'react';
import type { NotificationState } from '../push/notification-state.js';
import { readWish } from '../push/notifications.js';
import { useNotifications } from '../push/use-notifications.js';
import { useOsActions } from './os-context.js';
import { useDismissed } from './use-dismissed.js';
import { isStandalone } from './use-install.js';

const AFTER: Partial<Record<NotificationState, string>> = {
	on: 'Notifications are on. Settings → Phone and tablet has the rest.',
	blocked: 'Notifications are blocked. Settings → Phone and tablet says how to allow them.',
};

export const NotificationsLine = () => {
	const { isPhoneKey } = useOsActions();
	const [isDismissed, dismiss] = useDismissed('crew.notificationsHintDismissed');
	// Turned off in Settings: that was the answer.
	const [isDeclined] = useState(() => readWish() === 'off');
	const isHidden = isDismissed || isDeclined;
	// What pressing it here came to is said, not only what was already so.
	const [isPressed, setIsPressed] = useState(false);
	const { state, isBusy, line, turnOn } = useNotifications(
		isPhoneKey && !isHidden && isStandalone(),
	);

	const after = isPressed && state ? AFTER[state] : undefined;

	if (isHidden || (state !== 'off' && !after)) {
		return null;
	}

	return (
		<div className="os-hint-line">
			<span>
				{after ?? (isPressed ? line : null) ?? 'Want to know when a session needs you?'}{' '}
				{!after && (
					<button
						type="button"
						className="os-link"
						disabled={isBusy}
						onClick={() => {
							setIsPressed(true);
							turnOn();
						}}
					>
						Turn on notifications
					</button>
				)}
			</span>
			<button type="button" className="os-icon-btn sm" aria-label="Dismiss" onClick={dismiss}>
				✕
			</button>
		</div>
	);
};
