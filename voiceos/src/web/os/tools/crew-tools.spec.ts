import { describe, expect, it } from 'bun:test';
import { reposPage, workstreamsPage } from './crew-tools.js';

describe('the pages of what crew holds', () => {
	it.each([workstreamsPage, reposPage])(
		'voice is told what failed by its state, never by its name',
		({ describe: describePage }) => {
			const { context, summary } = describePage({
				data: {
					rows: [
						{ id: 'a', name: 'issue-tracker', isFailed: false },
						{ id: 'b', name: 'signals', isFailed: true },
					],
				},
			} as never);

			expect(context).toMatchObject({ total: 2, failing: ['signals'] });
			expect(summary).toStartWith('2 ');
		},
	);

	it.each([workstreamsPage, reposPage])(
		'nothing read yet → no count, where none at all is said',
		({ describe: describePage }) => {
			expect(describePage({ data: { rows: null } } as never).summary).toBe('');
			expect(describePage({ data: { rows: [] } } as never).summary).toStartWith('0 ');
		},
	);
});
