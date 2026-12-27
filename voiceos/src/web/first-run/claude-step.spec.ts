import { describe, expect, it } from 'bun:test';
import { claudeStateOf, describeClaudeStep } from './claude-step.js';

describe('describeClaudeStep', () => {
	it.each([
		['not read yet', null, false, 'unknown', 'Looking for Claude Code'],
		[
			'not installed',
			{ isInstalled: false, isSignedIn: null },
			false,
			'missing',
			'Install Claude Code first',
		],
		[
			'installed, signed out',
			{ isInstalled: true, isSignedIn: false },
			false,
			'missing',
			'Sign in to Claude Code',
		],
		[
			'installed, signed in',
			{ isInstalled: true, isSignedIn: true },
			true,
			'ready',
			'Installed and signed in',
		],
		[
			'installed, and it did not say',
			{ isInstalled: true, isSignedIn: null },
			true,
			'installed',
			'Installed',
		],
	] as const)('%s → ready: %p, %s', (_, status, isReady, state, title) => {
		expect(describeClaudeStep(status)).toMatchObject({ isReady, title });
		expect(claudeStateOf(status)).toBe(state);
	});
});
