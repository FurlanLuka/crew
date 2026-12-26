import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeServer, describeIssue, describeStages, readCheck } from './derive.js';
import type { CrewCheckStatus, CrewWorktree } from './types.js';

// The shapes crew's own tests write: what the page reads is what crew prints.
const golden = <T>(name: string): T =>
	JSON.parse(readFileSync(join(import.meta.dir, '..', '..', '..', 'testdata', name), 'utf8')) as T;

const WORKTREES = golden<CrewWorktree[]>('ls-worktrees-setup.json');

describe('describeIssue', () => {
	it('a server that never answered says so', () =>
		expect(
			describeIssue({
				stage: 'smoke',
				project: 'store-front',
				server: 'web',
				reason: 'not listening',
				detail: 'ready on :3000',
			}),
		).toBe('web is not listening · ready on :3000'));

	it('under a line that already names the project, the project is not said twice', () => {
		const issue = { stage: 'install', project: 'checkout-api', detail: 'ERR_PNPM' } as const;

		expect(describeIssue(issue)).toBe('checkout-api install failed · ERR_PNPM');
		expect(describeIssue(issue, { isNamed: false })).toBe('install failed · ERR_PNPM');
	});
});

describe('describeStages', () => {
	it('a failed install → checkout passed, install failed, servers never tried', () => {
		expect(describeStages('install')).toEqual([
			{ name: 'checkout', status: 'ok' },
			{ name: 'install', status: 'bad' },
			{ name: 'servers', status: 'skip' },
		]);
	});
});

describe('readCheck (crew check project --status goldens)', () => {
	it('passed → ready, with when', () => {
		expect(readCheck(golden<CrewCheckStatus>('check-status-passed.json'), 'store-api', [])).toEqual(
			{
				state: 'passed',
				failure: null,
				at: '2026-10-02T09:30:00Z',
			},
		);
	});

	it('failed → the install failure crew recorded', () => {
		const view = readCheck(golden<CrewCheckStatus>('check-status-failed.json'), 'store-api', []);

		expect(view.state).toBe('failed');
		expect(view.failure?.stage).toBe('install');
		expect(view.failure?.detail).toContain('ERR_PNPM_NO_MATCHING_VERSION');
	});

	it('never checked → none; a kept failed check/<p> target still says failed', () => {
		const none = golden<CrewCheckStatus>('check-status-none.json');

		expect(readCheck(none, 'signals', [])).toEqual({ state: 'none', failure: null, at: null });
		expect(readCheck(none, 'store-api', WORKTREES).state).toBe(
			WORKTREES.some((row) => row.ref === 'check/store-api' && row.issues?.length)
				? 'failed'
				: 'none',
		);
	});
});

describe('describeServer', () => {
	it.each([
		[{ name: 'web', port: 3000 }, 'web :3000'],
		[{ name: 'web', port: 0 }, 'web'],
		[{ name: 'web' }, 'web'],
	])('%j → %p', (server, text) => expect(describeServer(server)).toBe(text));
});
