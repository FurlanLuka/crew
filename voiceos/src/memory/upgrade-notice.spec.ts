import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeUpgrade, dismissUpgradeNotice, takeUpgradeNotice } from './upgrade-notice.js';

describe('describeUpgrade', () => {
	it('a fresh install → nothing to say', () => {
		expect(describeUpgrade({ hasRunBefore: false, groups: ['Work'] })).toBeNull();
	});

	it('a 7.x Mac → the new words, the backup and the way back, groups by name, and what did not carry over', () => {
		const notice = describeUpgrade({ hasRunBefore: true, groups: ['Checkout work', 'Ops'] }) ?? '';

		expect(notice.split('\n')).toEqual([
			'crew 8.0: workspaces are now projects, and worktrees are workstreams — each one its repos, its checkout and one main session, with tasks beside it.',
			'crew backed up your 7.x setup first: Settings → Backups → Restore goes back to it.',
			'Your groups (Checkout work, Ops) are gone — workstreams group by project now.',
			'Messages one session had queued for another, and work asks waiting on your OK, did not carry over: sessions now open a task for that.',
		]);
	});

	it('a 7.x Mac with no groups → groups said gone, none named', () => {
		const notice = describeUpgrade({ hasRunBefore: true, groups: [] }) ?? '';

		expect(notice).toContain('Groups are gone — workstreams group by project now.');
		expect(notice).not.toContain('Your groups');
	});
});

describe('takeUpgradeNotice', () => {
	it('once: the second start says nothing', () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-upgrade-'));
		const params = {
			markerFile: join(dir, 'upgrade-8.json'),
			sessionsFile: join(dir, 'sessions.json'),
			groupsFile: join(dir, 'groups.json'),
		};

		writeFileSync(params.sessionsFile, '{}');
		writeFileSync(params.groupsFile, JSON.stringify({ groups: [{ id: 'g1', name: 'Work' }] }));

		expect(takeUpgradeNotice(params)).toContain('Your groups (Work) are gone');
		expect(existsSync(params.markerFile)).toBe(true);
		// Restarted before anyone read it: said again.
		expect(takeUpgradeNotice(params)).toContain('Your groups (Work) are gone');
		dismissUpgradeNotice(params.markerFile);
		expect(takeUpgradeNotice(params)).toBeNull();
	});

	it('a marker from before dismissal was recorded counts as read', () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-upgrade-'));
		const markerFile = join(dir, 'upgrade-8.json');

		writeFileSync(markerFile, JSON.stringify({ shown: '2026-12-01T00:00:00Z' }));
		expect(
			takeUpgradeNotice({ markerFile, sessionsFile: join(dir, 's'), groupsFile: join(dir, 'g') }),
		).toBeNull();
	});
});
