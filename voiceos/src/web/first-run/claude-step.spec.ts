import { describe, expect, it } from 'bun:test';
import { describeClaudeStep } from './claude-step.js';

describe('describeClaudeStep', () => {
	it.each([
		['not read yet', null, false, 'Looking for Claude Code'],
		['not installed', { isInstalled: false, isSignedIn: null }, false, 'Install Claude Code first'],
		[
			'installed, signed out',
			{ isInstalled: true, isSignedIn: false },
			false,
			'Sign in to Claude Code',
		],
		[
			'installed, signed in',
			{ isInstalled: true, isSignedIn: true },
			true,
			'Installed and signed in',
		],
		['installed, and it did not say', { isInstalled: true, isSignedIn: null }, true, 'Installed'],
	] as const)('%s → ready: %p', (_, status, isReady, title) =>
		expect(describeClaudeStep(status)).toMatchObject({ isReady, title }),
	);
});
