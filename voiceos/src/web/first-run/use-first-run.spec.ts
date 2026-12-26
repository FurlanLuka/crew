import { describe, expect, it } from 'bun:test';
import { phaseOf } from './use-first-run.js';

describe('phaseOf', () => {
	it.each([
		['nothing read', null, 'over'],
		['never begun', { isOnboarded: false, isSettingUp: false }, 'new'],
		['begun', { isOnboarded: false, isSettingUp: true }, 'underway'],
		['finished', { isOnboarded: true, isSettingUp: false }, 'over'],
	] as const)('%s → %s', (_, kept, phase) => expect(phaseOf(kept)).toBe(phase));
});
