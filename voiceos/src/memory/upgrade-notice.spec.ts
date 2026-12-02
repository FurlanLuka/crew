import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeUpgrade, dismissUpgradeNotice, takeUpgradeNotice } from './upgrade-notice.js';

describe('describeUpgrade', () => {
	it('a fresh install → nothing to say', () => {
		expect(describeUpgrade({ hasRunBefore: false })).toBeNull();
	});

	it('a 7.x Mac → the new words, the backup and the way back, what did not carry over, and that voice is gone; nothing on groups, which carry over', () => {
		const notice = describeUpgrade({ hasRunBefore: true }) ?? '';

		expect(notice.split('\n')).toEqual([
			'crew 8.0: workspaces are now projects, and worktrees are workstreams — each one its repos, its checkout and one main session, with tasks beside it.',
			'crew backed up your 7.x setup first: Settings → Backups → Restore goes back to it.',
			'Messages one session had queued for another, and work asks waiting on your OK, did not carry over: sessions now open a task for that.',
			'Voice is gone in this build: type to a session, or dictate into its box with the mic.',
		]);
	});
});

describe('takeUpgradeNotice', () => {
	it('once: the second start says nothing', () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-upgrade-'));
		const params = {
			markerFile: join(dir, 'upgrade-8.json'),
			sessionsFile: join(dir, 'sessions.json'),
		};

		writeFileSync(params.sessionsFile, '{}');

		expect(takeUpgradeNotice(params)).toContain('crew backed up your 7.x setup first');
		expect(existsSync(params.markerFile)).toBe(true);
		// Restarted before anyone read it: said again.
		expect(takeUpgradeNotice(params)).toContain('crew backed up your 7.x setup first');
		dismissUpgradeNotice(params.markerFile);
		expect(takeUpgradeNotice(params)).toBeNull();
	});

	it('a marker from before dismissal was recorded counts as read', () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-upgrade-'));
		const markerFile = join(dir, 'upgrade-8.json');

		writeFileSync(markerFile, JSON.stringify({ shown: '2026-12-01T00:00:00Z' }));
		expect(takeUpgradeNotice({ markerFile, sessionsFile: join(dir, 's') })).toBeNull();
	});
});

describe('a notice saved by an earlier 8.0 build', () => {
	it('unread, saying groups are gone → said again without that line', () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-upgrade-'));
		const markerFile = join(dir, 'upgrade-8.json');

		writeFileSync(
			markerFile,
			JSON.stringify({
				shown: '2026-12-01T00:00:00Z',
				text: 'crew 8.0: workstreams.\nYour groups (Work) are gone — workstreams group by project now.\nQueues did not carry over.',
				dismissed: false,
			}),
		);

		expect(takeUpgradeNotice({ markerFile, sessionsFile: join(dir, 's') })).toBe(
			'crew 8.0: workstreams.\nQueues did not carry over.',
		);
	});
});
