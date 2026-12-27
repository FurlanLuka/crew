// What the first run says of Claude Code, pure: installed, signed in, or still being asked.
import type { ApiClaudeStatus } from '../../api/schema.js';

export interface ClaudeStep {
	title: string;
	lead: string;
	// Nothing to do here. An answer Claude Code did not give counts as signed in: its own session says
	// so if it is not.
	isReady: boolean;
}

// installed: it did not say whether anyone is signed in; unknown: not read yet.
export type ClaudeState = 'unknown' | 'missing' | 'installed' | 'ready';

export const claudeStateOf = (status: ApiClaudeStatus | null): ClaudeState => {
	if (!status) {
		return 'unknown';
	}

	if (!status.isInstalled || status.isSignedIn === false) {
		return 'missing';
	}

	return status.isSignedIn ? 'ready' : 'installed';
};

// null: not read yet.
export const describeClaudeStep = (status: ApiClaudeStatus | null): ClaudeStep => {
	if (!status) {
		return {
			title: 'Looking for Claude Code',
			lead: 'Your sessions are Claude Code sessions, on this Mac.',
			isReady: false,
		};
	}

	if (!status.isInstalled) {
		return {
			title: 'Install Claude Code first',
			lead: 'Your sessions are Claude Code sessions, so crew needs it installed and signed in on this Mac.',
			isReady: false,
		};
	}

	if (status.isSignedIn === false) {
		return {
			title: 'Sign in to Claude Code',
			lead: 'It is installed. Sign in once, and every session uses it.',
			isReady: false,
		};
	}

	return status.isSignedIn
		? {
				title: 'Installed and signed in',
				lead: 'Every session here is a Claude Code session on your own account.',
				isReady: true,
			}
		: {
				title: 'Installed',
				lead: 'It did not say whether you are signed in. Setup tells you if you are not.',
				isReady: true,
			};
};
