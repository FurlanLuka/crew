import { describe, expect, it } from 'bun:test';
import { type ActionParam, MAX_PANE_TEXT } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import {
	type AnyViewTool,
	action,
	defineMutation,
	defineTool,
	param,
	root,
} from './define-tool.js';

const fields = z.object({
	role: z.enum(['admin', 'viewer']).optional(),
	team: z.enum(['Sales', 'Growth']).default('Sales'),
	name: z.string(),
	page: z.number().int().min(1).default(1),
});

const tool = (): AnyViewTool<unknown> =>
	defineTool({
		name: 'users-table',
		fields,
		load: async () => ({}),
		describe: () => ({ title: 'Admins', context: {} }),
		actions: () => [false, null, action('next', 'Next page', { name: 'users-table' })],
		component: () => null,
	});

describe('defineTool', () => {
	it('only a title and context → spoken title, summary, speech and size filled; undefined context dropped', () => {
		const described = tool().describe({ fields: {}, data: {} });

		expect(described).toEqual({
			title: 'Admins',
			spokenTitle: 'the admins',
			subtitle: '',
			summary: '',
			speech: "Here's the admins.",
			context: {},
			entities: [],
		});
		expect(tool().size).toBe('wide');
	});

	it('a text → its newest 16,000 characters, counted by code point; a blank one is left out', () => {
		const withText = (text: string) =>
			defineTool({
				name: 'session',
				load: async () => ({}),
				describe: () => ({ title: 'Session', context: {}, text }),
				component: () => null,
			}).describe({ fields: {}, data: {} });
		const long = `${'😀'.repeat(10)}${'x'.repeat(MAX_PANE_TEXT - 1)}end`;

		expect(withText('Running the tests.').text).toBe('Running the tests.');
		expect(withText(long).text).toBe(`${'x'.repeat(MAX_PANE_TEXT - 3)}end`);
		expect(Array.from(withText(`${'😀'.repeat(MAX_PANE_TEXT)}`).text ?? '')).toHaveLength(
			MAX_PANE_TEXT,
		);
		expect('text' in withText('  ')).toBe(false);
	});

	it('falsy entries in actions → dropped, so `cond && action(...)` needs no spread', () => {
		expect(
			tool()
				.actions({ fields: {}, data: {} })
				.map((a) => a.id),
		).toEqual(['next']);
	});

	it('with → a target naming the tool, unset values left out and nulls kept as "cleared"', () => {
		const view = defineTool({
			name: 'users-table',
			fields,
			load: async () => null,
			describe: () => ({ title: 'x', context: {} }),
			component: () => null,
		});

		expect(view.with({ role: undefined, team: 'Sales', name: null })).toEqual({
			tool: 'users-table',
			args: { team: 'Sales', name: null },
		});
	});

	it('withAny → the same target, for a patch whose keys are only known at run time', () => {
		const view = tool();
		const field = 'page';

		expect(view.withAny({ [field]: 2 })).toEqual({ tool: 'users-table', args: { page: 2 } });
	});

	it('no fields → a tool with an empty schema', () => {
		const overview = defineTool({
			name: 'overview',
			load: async () => 3,
			describe: ({ data }) => ({ title: `${data} people`, context: {} }),
			component: () => null,
		});

		expect(overview.fields.safeParse({}).success).toBe(true);
	});

	it('a mutation → `self` in its run, so an undo can call the same tool back', async () => {
		const update = defineMutation({
			name: 'update-user',
			fields: z.object({ id: z.string() }),
			run: async ({ fields: f, self }) => ({
				status: 'done',
				speech: 'Done.',
				undo: self.with({ id: f.id }),
			}),
		});

		const result = await update.run({ fields: { id: 'u_3' }, api: null });

		expect(result.status === 'done' ? result.undo : null).toEqual({
			tool: 'update-user',
			args: { id: 'u_3' },
		});
	});
});

describe('action', () => {
	it.each([
		['a tool', { name: 'teams' }, {}, { tool: 'teams', args: {}, placement: 'replace' }],
		[
			'a target with args, beside',
			{ tool: 'user-profile', args: { id: 'u_3' } },
			{ placement: 'beside' },
			{ tool: 'user-profile', args: { id: 'u_3' }, placement: 'beside' },
		],
		[
			'close, as a new group',
			'close' as const,
			{ placement: 'new' },
			{ tool: '@close', placement: 'new' },
		],
	] as const)('%s → the spec', (_name, target, options, expected) => {
		expect(action('a', 'A', target, options)).toMatchObject(expected);
	});

	it('confirm, destructive and suggest set → kept; unset → absent, so the server decides', () => {
		expect(
			action('a', 'A', 'close', { confirm: 'Sure?', destructive: true, suggest: false }),
		).toMatchObject({
			confirm: 'Sure?',
			destructive: true,
			suggest: false,
		});
		expect(action('a', 'A', 'close', { hint: 'row 3' }).hint).toBe('row 3');
		expect(Object.keys(action('a', 'A', 'close'))).toEqual([
			'id',
			'label',
			'tool',
			'placement',
			'args',
			'params',
		]);
	});
});

describe('param', () => {
	it.each<[string, ActionParam, ActionParam]>([
		['text', param.text(), { type: 'text' }],
		[
			'verbatim text',
			param.text('The note', { verbatim: true }),
			{ type: 'text', description: 'The note', verbatim: true },
		],
		[
			'dictated text is verbatim too',
			param.text('The message', { dictate: true }),
			{ type: 'text', description: 'The message', verbatim: true, dictate: true },
		],
		[
			'dictated text with its own words',
			param.text('The message', { dictate: { start: 'input', send: 'send' } }),
			{
				type: 'text',
				description: 'The message',
				verbatim: true,
				dictate: { start: 'input', send: 'send' },
			},
		],
		[
			'text that speech goes to is verbatim too',
			param.text('The message', { direct: true }),
			{ type: 'text', description: 'The message', verbatim: true, direct: true },
		],
		[
			'a bounded number',
			param.number('Seats', { min: 1, max: 9 }),
			{ type: 'number', description: 'Seats', min: 1, max: 9 },
		],
		['a choice', param.oneOf(['admin', 'viewer']), { type: 'enum', options: ['admin', 'viewer'] }],
		[
			'a described choice that "any" clears',
			param.oneOf(['admin', 'viewer'], { clearable: true, description: 'The role' }),
			{ type: 'enum', options: ['admin', 'viewer'], clearable: true, description: 'The role' },
		],
		['an entity', param.entity('The person'), { type: 'entity', description: 'The person' }],
	])('%s → only what was given, nothing undefined on the wire', (_name, built, expected) => {
		expect(built).toEqual(expected);
	});
});

describe('root', () => {
	it('no placement given → opens as a new group', () => {
		expect(root('teams', 'Show teams', { name: 'teams' }).placement).toBe('new');
	});

	it('a placement given → kept', () => {
		expect(root('teams', 'Show teams', { name: 'teams' }, { placement: 'beside' }).placement).toBe(
			'beside',
		);
	});
});
