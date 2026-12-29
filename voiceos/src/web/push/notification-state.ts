// Whether this phone can be notified and is, pure: what its browser allows, then what crew holds.
import type { PhonePlatform } from '../phone.js';

export interface BrowserFacts {
	platform: PhonePlatform;
	isStandalone: boolean;
	// Only a page over HTTPS, its certificate trusted, may be notified.
	isSecure: boolean;
	hasPush: boolean;
	permission: NotificationPermission;
}

export type NotificationState =
	'insecure' | 'needs_install' | 'unsupported' | 'blocked' | 'off' | 'on';

// Off and on are crew's to say, and only once the browser stands in the way of neither.
export const stateOf = (
	{ platform, isStandalone, isSecure, hasPush, permission }: BrowserFacts,
	isSubscribed: boolean,
): NotificationState => {
	if (!isSecure) {
		return 'insecure';
	}

	// An iPhone notifies only for an app on its home screen, and shows a page in Safari no way to ask.
	if (platform === 'ios' && !isStandalone) {
		return 'needs_install';
	}

	if (!hasPush) {
		return 'unsupported';
	}

	if (permission === 'denied') {
		return 'blocked';
	}

	return isSubscribed && permission === 'granted' ? 'on' : 'off';
};

// Why it is neither on nor to be turned on here.
export const describeObstacle = (
	state: NotificationState,
	{ platform, isStandalone }: Pick<BrowserFacts, 'platform' | 'isStandalone'>,
): string | null => {
	switch (state) {
		case 'insecure':
			return "Notifications need a secure (https) address, and this one isn't. On the computer, set up Tailscale in Settings → Phone and tablet, make a new code, and save crew again from it.";
		case 'needs_install':
			return "iPhone only sends notifications to apps saved to the home screen. Open this phone's link again, or make a new code on the computer, save crew from that page, and open it from its icon.";
		case 'unsupported':
			return platform === 'ios'
				? 'This iPhone or iPad needs iOS 16.4 or later for notifications.'
				: "This browser can't show notifications.";
		case 'blocked':
			return platform === 'ios'
				? "Notifications are blocked for crew. Allow them in this phone's Settings → Notifications → crew, then come back here."
				: isStandalone
					? "Notifications are blocked for crew. Hold the crew icon → App info → Notifications and allow them, or do it in the browser's settings for this site, then come back here."
					: "Notifications are blocked for crew. Allow them in the browser's settings for this site, then come back here.";
		default:
			return null;
	}
};

// The key a subscription was made with, as crew writes its own; null when the browser does not say.
export const keyOf = (key: ArrayBuffer | null | undefined): string | null =>
	key
		? btoa(String.fromCharCode(...new Uint8Array(key)))
				.replaceAll('+', '-')
				.replaceAll('/', '_')
				.replaceAll('=', '')
		: null;
