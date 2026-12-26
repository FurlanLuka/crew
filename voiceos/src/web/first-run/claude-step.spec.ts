import { describe, expect, it } from 'bun:test';
import { describeClaudeStep } from './claude-step.js';

describe('describeClaudeStep', () => {
	it.each([
		['not read yet', null, false],
		['not installed', { isInstalled: false, isSignedIn: null }, false],
		['installed, signed out', { isInstalled: true, isSignedIn: false }, false],
		['installed, signed in', { isInstalled: true, isSignedIn: true }, true],
		['installed, and it did not say', { isInstalled: true, isSignedIn: null }, true],
	] as const)('%s → ready: %p', (_, status, isReady) =>
		expect(describeClaudeStep(status).isReady).toBe(isReady),
	);
});
