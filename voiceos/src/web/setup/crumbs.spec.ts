import { describe, expect, it } from 'bun:test';
import { crumbsFor, pageAbove } from './crumbs.js';

describe('breadcrumbs', () => {
	it('a workstream page sits under its project, which is the board', () => {
		expect(
			crumbsFor({ page: 'rename', ref: 'store-front/main' }).map((crumb) => crumb.label),
		).toEqual(['store-front', 'main', 'Rename']);
		expect(crumbsFor({ page: 'worktree', ref: 'store-front/main' })[0]?.page).toEqual({
			page: 'board',
			tab: 'workspaces',
		});
		expect(crumbsFor({ page: 'worktree-new', workspace: 'store-front' })).toEqual([
			{ label: 'Workstreams', page: { page: 'board', tab: 'workspaces' } },
			{ label: 'New workstream' },
		]);
		expect(crumbsFor({ page: 'project', name: 'signals' })[0]?.label).toBe('Repos');
	});

	it('Esc goes up one: rename → the workstream, a repo → its tab, a workstream → the board, chat → the board, the board → nowhere', () => {
		expect(pageAbove({ page: 'rename', ref: 'store-front/main' })).toEqual({
			page: 'worktree',
			ref: 'store-front/main',
		});
		expect(pageAbove({ page: 'project', name: 'signals' })).toEqual({
			page: 'board',
			tab: 'projects',
		});
		expect(pageAbove({ page: 'worktree', ref: 'store-front/main' })).toEqual({
			page: 'board',
			tab: 'workspaces',
		});
		expect(pageAbove({ page: 'chat' })).toEqual({ page: 'board', tab: 'workspaces' });
		expect(pageAbove({ page: 'import' })).toEqual({ page: 'settings' });
		expect(pageAbove({ page: 'board', tab: 'workspaces' })).toBeNull();
	});
});
