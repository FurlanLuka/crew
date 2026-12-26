import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { defineCollection } from './collection.js';
import { defineTool } from './define-tool.js';

interface Page {
	items: { id: string; name: string }[];
	page: number;
	pages: number;
}

type Row = Page['items'][number];

const profile = defineTool({
	name: 'profile',
	fields: z.object({ id: z.string() }),
	load: async () => null,
	describe: () => ({ title: 'x', context: {} }),
	component: () => null,
});

const list = (options: { open?: boolean } = {}) =>
	defineCollection({
		name: 'people',
		fields: z.object({ team: z.string().optional(), page: z.number().default(1) }),
		load: async (): Promise<Page> => ({ items: [], page: 1, pages: 1 }),
		describe: () => ({ title: 'People', context: { pane: 'people' } }),
		rows: {
			items: (d) => d.items,
			id: (r: Row) => r.id,
			label: (r: Row, i: number) => `${r.name} (row ${i + 1})`,
			...(options.open === false ? {} : { open: (r: Row) => profile.with({ id: r.id }) }),
			limit: 3,
		},
		component: () => null,
	});

const page = (n: number, pages: number, count = 4): Page => ({
	items: Array.from({ length: count }, (_, i) => ({ id: `u${i}`, name: `P${i}` })),
	page: n,
	pages,
});

const ids = (tool: ReturnType<typeof list>, data: Page, fields = { page: data.page }) =>
	tool.actions({ fields, data }).map((a) => a.id);

describe('defineCollection', () => {
	it('rows → entities and context rows from the labels, capped at the limit', () => {
		const described = list().describe({ fields: { page: 1 }, data: page(1, 1) });

		expect(described.entities).toEqual([
			{ id: 'u0', label: 'P0 (row 1)' },
			{ id: 'u1', label: 'P1 (row 2)' },
			{ id: 'u2', label: 'P2 (row 3)' },
		]);
		expect(described.context).toEqual({
			pane: 'people',
			rows: ['P0 (row 1)', 'P1 (row 2)', 'P2 (row 3)'],
		});
	});

	it('rows with open → an open action per row, beside, the first two as chips', () => {
		const actions = list().actions({ fields: { page: 1 }, data: page(1, 1) });

		expect(actions.slice(0, 3)).toMatchObject([
			{
				id: 'open:u0',
				label: 'Open P0 (row 1)',
				tool: 'profile',
				args: { id: 'u0' },
				placement: 'beside',
				suggest: true,
			},
			{ id: 'open:u1', suggest: true },
			{ id: 'open:u2', suggest: false },
		]);
	});

	it('rows without open → no open actions', () => {
		expect(ids(list({ open: false }), page(1, 1))).toEqual([]);
	});
});

describe('defineCollection: hints', () => {
	const hinted = (placement?: 'new') =>
		defineCollection({
			name: 'people',
			fields: z.object({ page: z.number().default(1) }),
			load: async (): Promise<Page> => ({ items: [], page: 1, pages: 1 }),
			describe: () => ({ title: 'People', context: {} }),
			rows: {
				items: (d) => d.items,
				id: (r: Row) => r.id,
				label: (r: Row) => r.name,
				hint: (_r: Row, i: number) => `row ${i + 1}`,
				open: (r: Row) => profile.with({ id: r.id }),
				...(placement ? { placement } : {}),
			},
			component: () => null,
		});

	it('rows with a hint → Jev reads label and hint; the spoken label is the name alone', () => {
		const described = hinted().describe({ fields: { page: 1 }, data: page(1, 1, 1) });

		expect(described.entities).toEqual([{ id: 'u0', label: 'P0 (row 1)', spoken: 'P0' }]);
		expect(described.context).toEqual({ rows: ['P0 (row 1)'] });
	});

	it('rows with a hint → the open chip says the name, the hint rides along for Jev', () => {
		const [open] = hinted().actions({ fields: { page: 1 }, data: page(1, 1, 1) });

		expect(open).toMatchObject({ label: 'Open P0', hint: 'row 1', placement: 'beside' });
	});

	it('rows.placement new → opened rows start a new group', () => {
		const [open] = hinted('new').actions({ fields: { page: 1 }, data: page(1, 1, 1) });

		expect(open?.placement).toBe('new');
	});
});
