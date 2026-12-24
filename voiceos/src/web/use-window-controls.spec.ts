import { describe, expect, it } from 'bun:test';
import { hasWindowControls } from './use-window-controls.js';

const IPAD = { width: 1032, height: 1376 };

describe('hasWindowControls', () => {
	it.each([
		['full screen, upright', true, { width: 1032, height: 1376 }, IPAD, false],
		['full screen, on its side', true, { width: 1376, height: 1032 }, IPAD, false],
		['full screen, a little short', true, { width: 1376, height: 1008 }, IPAD, false],
		['a window', true, { width: 1100, height: 789 }, IPAD, true],
		['tiled to half the screen', true, { width: 688, height: 1032 }, IPAD, true],
		['full width, not full height', true, { width: 1376, height: 922 }, IPAD, true],
		['in Safari, which has its own bar', false, { width: 1100, height: 789 }, IPAD, false],
		['an iPhone', true, { width: 440, height: 800 }, { width: 440, height: 956 }, false],
	])('%s', (_name, isIosApp, window, screen, expected) =>
		expect(hasWindowControls({ isIosApp, window, screen })).toBe(expected),
	);
});
