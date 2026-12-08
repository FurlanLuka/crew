import { describe, expect, it } from 'bun:test';
import { crumbsFor, pageAbove } from './crumbs.js';

describe('breadcrumbs', () => {
	it('a workstream page sits under its project, which is the board', () => {
		expect(
			crumbsFor({ page: 'rename', ref: 'store-front/main' }).map((crumb) => crumb.label),
		).toEqual(['store-front', 'main', 'Rename']);
		expect(crumbsFor({ page: 'workstream', ref: 'store-front/main' })[0]?.page).toEqual({
			page: 'board',
			tab: 'workstreams',
		});
		expect(crumbsFor({ page: 'workstream-new', project: 'store-front' })).toEqual([
			{ label: 'Workstreams', page: { page: 'board', tab: 'workstreams' } },
			{ label: 'New workstream' },
		]);
		expect(crumbsFor({ page: 'repo', name: 'signals' })[0]?.label).toBe('Repos');
	});

	it('Esc goes up one: rename → the workstream, a repo → its tab, a workstream → the board, chat → the board, the board → nowhere', () => {
		expect(pageAbove({ page: 'rename', ref: 'store-front/main' })).toEqual({
			page: 'workstream',
			ref: 'store-front/main',
		});
		expect(pageAbove({ page: 'repo', name: 'signals' })).toEqual({
			page: 'board',
			tab: 'repos',
		});
		expect(pageAbove({ page: 'workstream', ref: 'store-front/main' })).toEqual({
			page: 'board',
			tab: 'workstreams',
		});
		expect(pageAbove({ page: 'chat' })).toEqual({ page: 'board', tab: 'workstreams' });
		expect(pageAbove({ page: 'import' })).toEqual({ page: 'settings' });
		expect(pageAbove({ page: 'board', tab: 'workstreams' })).toBeNull();
	});
});
