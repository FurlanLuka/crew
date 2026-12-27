import { describe, expect, it } from 'bun:test';
import { SETUP_ORIENTATION } from './setup-session.js';

describe('SETUP_ORIENTATION', () => {
	it("speaks crew 8.0's words — repo, project, workstream — and its commands", () => {
		expect(SETUP_ORIENTATION).not.toMatch(/workspace|worktree/i);
		expect(SETUP_ORIENTATION).toContain('crew check repo <name>');
		expect(SETUP_ORIENTATION).toContain('crew setup status <project>/<workstream>');
	});

	it('a first project: one repo, asked for; none found → a folder or a link; then it stops for the page', () => {
		const first = SETUP_ORIENTATION.split('\n').find((line) => line.startsWith('A first project'));

		expect(first).toContain('crew add project --scan');
		expect(first).toContain('ask for a folder or a Git link');
		expect(first).toContain('`<repo>/main`');
		expect(first).toContain('say it is ready and stop');
	});

	it('the page may be on another device → no localhost links, addresses that open there offered', () => {
		expect(SETUP_ORIENTATION).toContain('never link a localhost address');
		expect(SETUP_ORIENTATION).toContain('crew dev restart <ref> --proxy');
	});
});
