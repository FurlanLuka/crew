import { describe, expect, it } from 'bun:test';
import { SETUP_ORIENTATION } from './setup-session.js';

describe('SETUP_ORIENTATION', () => {
	it("speaks crew 8.0's words — repo, project, workstream — and its commands", () => {
		expect(SETUP_ORIENTATION).not.toMatch(/workspace|worktree/i);
		expect(SETUP_ORIENTATION).toContain('crew check repo <name>');
		expect(SETUP_ORIENTATION).toContain('crew setup status <project>/<workstream>');
	});
});
