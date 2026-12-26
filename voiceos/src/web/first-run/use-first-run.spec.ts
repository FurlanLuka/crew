import { describe, expect, it } from 'bun:test';
import { phaseOf, shownPhaseOf } from './use-first-run.js';

describe('phaseOf', () => {
	it.each([
		['nothing read', null, 'over'],
		['never begun', { isOnboarded: false, isSettingUp: false }, 'new'],
		['begun', { isOnboarded: false, isSettingUp: true }, 'underway'],
		['finished', { isOnboarded: true, isSettingUp: false }, 'over'],
	] as const)('%s → %s', (_, kept, phase) => expect(phaseOf(kept)).toBe(phase));
});

describe('shownPhaseOf', () => {
	const NEW = { isOnboarded: false, isSettingUp: false };
	const UNDERWAY = { isOnboarded: false, isSettingUp: true };

	it.each([
		['the first read says new', { pressed: null, kept: NEW, hasShownChat: false }, 'new'],
		['Chat shown, then read as new', { pressed: null, kept: NEW, hasShownChat: true }, 'over'],
		[
			'Chat shown, begun in another tab',
			{ pressed: null, kept: UNDERWAY, hasShownChat: true },
			'over',
		],
		['Chat shown, started here', { pressed: 'new', kept: NEW, hasShownChat: true }, 'new'],
		['left here, not kept', { pressed: 'over', kept: UNDERWAY, hasShownChat: false }, 'over'],
	] as const)('%s → %s', (_, params, phase) => expect(shownPhaseOf(params)).toBe(phase));
});
