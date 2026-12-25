// What the page knows about the device it is on: a phone's own link, an app saved to the home screen, a
// large screen. Chat lays itself out by the window alone (small-screen.ts).

// A phone's link (/phone/<key>) carries its key: the address must stay as it is, so the saved app opens
// signed in.
export const isPhonePath = (pathname: string): boolean => pathname.startsWith('/phone/');

// The app saved to an iPhone's home screen, where no browser gesture goes back: navigator.standalone
// is Safari's alone, so an installed Android app, which has the system back, is never this.
export const isIosApp = (): boolean =>
	typeof navigator !== 'undefined' &&
	(navigator as Navigator & { standalone?: boolean }).standalone === true;

interface ScreenSize {
	width: number;
	height: number;
}

// A tablet or a computer by its screen, not its window: an iPad stays one however narrow its window
// is made. The shorter side tells, so a phone held sideways is still a phone.
export const isLargeScreen = ({ width, height }: ScreenSize): boolean =>
	Math.min(width, height) > 600;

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
