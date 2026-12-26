// The page's readers over crew's Go-written goldens: what the page reads is what crew prints.
import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import { describeCost, readLogText } from './readers.js';

describe('describeCost (crew rm … --dry-run --json)', () => {
	it("the workspace's last worktree → its checkouts, and the document says last", () => {
		const doc = readGolden<{ last: boolean }>('rm-worktree-dry-run-last.json');

		expect(doc.last).toBe(true);
		expect(describeCost(doc)).toEqual([
			{ label: 'admin/main · store-front', detail: 'nothing uncommitted · 1 KB' },
		]);
	});

	it("a project's removal with a workstream crew could not read → why, never 'nothing uncommitted'", () => {
		expect(describeCost(readGolden('rm-project-dry-run.json'))).toEqual([
			{ label: 'store-front/main · store-front', detail: '1 uncommitted file · 105 MB' },
			{ label: 'store-front/main · signals', detail: 'your own checkout: left alone' },
			{ label: 'store-front/wrk1', detail: "cost not read: project 'store-front' not found" },
			{ label: '3 open tasks', detail: 'closed with it' },
		]);
	});

	it('a worktree with work in it → what each checkout loses', () => {
		const rows = describeCost(readGolden('rm-worktree-dry-run.json'));

		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => row.label.includes(' · '))).toBe(true);
	});
});

describe('readLogText (crew dev logs / setup logs --json)', () => {
	it('the cleaned lines as text — no terminal escapes reach the page', () => {
		expect(readLogText(readGolden('dev-logs.json'))).toBe(
			'PORT=3000 pnpm dev\nready on http://localhost:3000',
		);
		expect(readLogText(readGolden('setup-logs.json'))).toContain('ERR_PNPM_NO_MATCHING_VERSION');
	});

	it('no document or no lines → nothing', () => {
		expect(readLogText(undefined)).toBe('');
		expect(readLogText({ lines: [] })).toBe('');
	});
});
