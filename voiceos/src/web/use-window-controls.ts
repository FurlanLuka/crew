// iPadOS draws a window's controls (close, minimise, tile) over an installed web app's top left
// corner, and neither a safe-area inset nor any other API says so. An installed app whose window is
// smaller than the screen has them: <html> is marked then, and window-controls.css makes room.
import { useLayoutEffect } from 'react';
import { isIosApp, isLargeScreen } from './phone.js';

// A full-screen page can come out a little short of the screen (a status bar, rounding).
const FULL_SCREEN_SLACK_PX = 40;

interface WindowSignals {
	isIosApp: boolean;
	window: { width: number; height: number };
	screen: { width: number; height: number };
}

// Compared by short and long side: iPadOS keeps the screen's size upright when the iPad is turned.
export const hasWindowControls = ({ isIosApp, window, screen }: WindowSignals): boolean => {
	if (!isIosApp || !isLargeScreen(screen)) {
		return false;
	}

	const isShort =
		Math.min(window.width, window.height) <
		Math.min(screen.width, screen.height) - FULL_SCREEN_SLACK_PX;
	const isNarrow =
		Math.max(window.width, window.height) <
		Math.max(screen.width, screen.height) - FULL_SCREEN_SLACK_PX;

	return isShort || isNarrow;
};

// Before the first paint, so the back arrow never starts under the controls; then as the window is
// resized or goes full screen.
export const useWindowControls = (): void => {
	useLayoutEffect(() => {
		const mark = () =>
			document.documentElement.toggleAttribute(
				'data-window-controls',
				hasWindowControls({
					isIosApp: isIosApp(),
					window: { width: window.innerWidth, height: window.innerHeight },
					screen: { width: window.screen.width, height: window.screen.height },
				}),
			);

		mark();
		window.addEventListener('resize', mark);

		return () => window.removeEventListener('resize', mark);
	}, []);
};
