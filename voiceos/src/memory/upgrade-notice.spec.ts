import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeUpgrade, takeUpgradeNotice } from './upgrade-notice.js';

describe('describeUpgrade', () => {
	it('a fresh install → nothing to say', () => {
		expect(describeUpgrade({ hasRunBefore: false, groups: ['Work'] })).toBeNull();
	});

	it('a 7.x Mac → workstreams, groups by name, and what did not carry over', () => {
		const notice = describeUpgrade({ hasRunBefore: true, groups: ['Work', 'Ops'] }) ?? '';

		expect(notice).toContain('workstreams');
		expect(notice).toContain('Yours were Work, Ops.');
		expect(notice).toContain('did not carry over');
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

		expect(takeUpgradeNotice(params)).toContain('Yours were Work.');
		expect(existsSync(params.markerFile)).toBe(true);
		expect(takeUpgradeNotice(params)).toBeNull();
	});
});
