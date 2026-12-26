// Whether Chat is drawn for a phone (Voice OS lays itself out by the screen: small-screen.ts): a phone's
// own link (/phone/<key>, which the server marks with window.__VOICEOS_PHONE__), or a narrow screen at
// load. Decided once: turning a phone sideways or narrowing a desktop window never swaps the whole tree
// mid-conversation.
const PHONE_MAX_WIDTH = 600;

declare global {
	interface Window {
		__VOICEOS_PHONE__?: boolean;
	}
}

// A phone's link carries its key: the address must stay as it is, so the saved app opens signed in.
export const isPhonePath = (pathname: string): boolean => pathname.startsWith('/phone/');

interface PhoneSignals {
	pathname: string;
	isMarked: boolean;
	width: number;
}

export const decideIsPhone = ({ pathname, isMarked, width }: PhoneSignals): boolean =>
	isPhonePath(pathname) || isMarked || width <= PHONE_MAX_WIDTH;

export const IS_PHONE_LINK =
	typeof window !== 'undefined' &&
	(isPhonePath(window.location.pathname) || window.__VOICEOS_PHONE__ === true);

// The app saved to an iPhone's home screen, where no browser gesture goes back: navigator.standalone
// is Safari's alone, so an installed Android app, which has the system back, is never this.
export const isIosApp = (): boolean =>
	typeof navigator !== 'undefined' &&
	(navigator as Navigator & { standalone?: boolean }).standalone === true;

// An installed app that loads another address (Settings from a card, a reload on the Voice OS tab) is still
// the phone's app: iPads are too wide to tell by size. A browser tab forgets it.
const PHONE_APP_KEY = 'crew.phoneApp';

const readIsPhoneApp = (): boolean => {
	try {
		if (IS_PHONE_LINK) {
			sessionStorage.setItem(PHONE_APP_KEY, '1');
		}

		return (
			sessionStorage.getItem(PHONE_APP_KEY) === '1' &&
			(isIosApp() || window.matchMedia('(display-mode: standalone)').matches)
		);
	} catch {
		return false;
	}
};

export const IS_PHONE =
	typeof window !== 'undefined' &&
	decideIsPhone({
		pathname: window.location.pathname,
		isMarked: readIsPhoneApp() || IS_PHONE_LINK,
		width: window.innerWidth,
	});

interface ScreenSize {
	width: number;
	height: number;
}

// A tablet or a computer by its screen, not its window: an iPad stays one however narrow its window
// is made. The shorter side tells, so a phone held sideways is still a phone.
export const isLargeScreen = ({ width, height }: ScreenSize): boolean =>
	Math.min(width, height) > PHONE_MAX_WIDTH;

export const IS_LARGE_SCREEN = typeof window !== 'undefined' && isLargeScreen(window.screen);

interface InstallSignals {
	isPhoneLink: boolean;
	isStandalone: boolean;
	isDismissed: boolean;
}

// The install guide: a phone's link opened in the browser, not yet saved, and not waved away.
export const shouldShowInstall = ({ isPhoneLink, isStandalone, isDismissed }: InstallSignals) =>
	isPhoneLink && !isStandalone && !isDismissed;

export type PhonePlatform = 'ios' | 'other';

// iPadOS reports itself as a Mac; its touch points give it away.
export const readPlatform = (userAgent: string, maxTouchPoints = 0): PhonePlatform =>
	/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
		? 'ios'
		: 'other';

// What to do once the microphone was refused: where this phone keeps that switch.
export const describeMicHelp = (platform: PhonePlatform, isStandalone: boolean): string => {
	if (platform !== 'ios') {
		return "Microphone blocked. Allow it in the browser's site settings, then tap the mic again.";
	}

	return isStandalone
		? 'Microphone blocked. Turn it on in Settings → crew → Microphone, then tap the mic again.'
		: 'Microphone blocked. Turn it on in Settings → Safari → Microphone, then tap the mic again.';
};
