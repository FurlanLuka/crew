import { describe, expect, it } from 'bun:test';
import type { ServerMessage } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import { action, defineMutation, defineTool, type NoFields } from './define-tool.js';
import { ToolRuntime } from './tool-runtime.js';

interface Api {
	users: (role?: string) => Promise<string[]>;
}

const tableFields = z.object({ role: z.enum(['admin', 'viewer']).optional() });

const usersTable = defineTool<typeof tableFields, string[], Api>({
	name: 'users-table',
	fields: tableFields,
	load: async ({ fields, api }) => api.users(fields.role),
	describe: ({ fields, data }) => ({
		title: fields.role ? 'Admins' : 'Everyone',
		subtitle: `${data.length} people`,
		context: { rows: data },
		entities: data.map((name, i) => ({ id: `u${i}`, label: name })),
	}),
	actions: ({ self }) => [action('next', 'Next page', self.with({}))],
	component: () => null,
});

const disableFields = z.object({ id: z.string() });

const disable = defineMutation<typeof disableFields, Api>({
	name: 'disable',
	fields: disableFields,
	run: async ({ fields }) => ({ status: 'done', speech: `${fields.id} disabled.` }),
});

const runtime = (users: Api['users'] = async (role) => (role ? ['Kofi'] : ['Kofi', 'Ana'])) =>
	new ToolRuntime<Api>({
		tools: [usersTable, disable],
		roots: [],
		api: { users },
	});

const request = (
	tool: string,
	args: Record<string, string | null>,
	resultId = 'r1',
): Extract<ServerMessage, { type: 'run_tool' }> => ({
	type: 'run_tool',
	requestId: 'q1',
	turnId: 't1',
	resultId,
	tool,
	args,
});

describe('ToolRuntime.run', () => {
	it('a view → a pane result with defaults filled (spoken title, summary, speech, size), its actions; data cached by result id', async () => {
		const rt = runtime();

		const reply = await rt.run(request('users-table', { role: 'admin' }));
		const result =
			reply.outcome.ok && reply.outcome.result.kind === 'view' ? reply.outcome.result.result : null;

		expect(result).toMatchObject({
			title: 'Admins',
			spokenTitle: 'the admins',
			subtitle: '1 people',
			summary: '1 people',
			speech: "Here's the admins.",
			size: 'wide',
			entities: [{ id: 'u0', label: 'Kofi' }],
			actions: [{ id: 'next' }],
		});
		expect(rt.cached('r1')).toEqual({
			tool: 'users-table',
			fields: { role: 'admin' },
			data: ['Kofi'],
		});
	});

	it('a null arg → treated as cleared, not as an invalid value', async () => {
		const reply = await runtime().run(request('users-table', { role: null }));
		const title =
			reply.outcome.ok && reply.outcome.result.kind === 'view'
				? reply.outcome.result.result.title
				: null;

		expect(title).toBe('Everyone');
	});

	it.each([
		['an unknown tool', request('nope', {}), 'UNKNOWN_TOOL'],
		['args the fields refuse', request('users-table', { role: 'owner' }), 'INVALID_ARGS'],
	] as const)('%s → %s, nothing cached', async (_name, message, code) => {
		const rt = runtime();

		const reply = await rt.run(message);

		expect(reply.outcome.ok ? null : reply.outcome.error.code).toBe(code);
		expect(rt.cached('r1')).toBeUndefined();
	});

	it('a loader that throws → LOAD_FAILED', async () => {
		const reply = await runtime(async () => {
			throw new Error('503');
		}).run(request('users-table', {}));

		expect(reply.outcome.ok ? null : reply.outcome.error.code).toBe('LOAD_FAILED');
	});

	it('a tool returning what the protocol refuses → INVALID_RESULT, nothing cached', async () => {
		const broken = defineMutation<typeof disableFields, Api>({
			name: 'broken',
			fields: disableFields,
			run: async () => ({ status: 'done' }) as never,
		});
		const badView = defineTool<typeof tableFields, string[], Api>({
			name: 'bad-view',
			fields: tableFields,
			load: async () => [],
			describe: () => ({ title: 'Bad', context: {}, entities: [{ id: 'x' }] as never }),
			component: () => null,
		});
		const rt = new ToolRuntime<Api>({
			tools: [broken, badView],
			roots: [],
			api: { users: async () => [] },
		});

		const mutation = await rt.run(request('broken', { id: 'u_3' }));
		const view = await rt.run(request('bad-view', {}));

		expect(mutation.outcome.ok ? null : mutation.outcome.error.code).toBe('INVALID_RESULT');
		expect(view.outcome.ok ? null : view.outcome.error.code).toBe('INVALID_RESULT');
		expect(rt.cached('r1')).toBeUndefined();
	});

	it('a mutation → its result, nothing cached', async () => {
		const rt = runtime();

		const reply = await rt.run(request('disable', { id: 'u_3' }));

		expect(reply.outcome).toEqual({
			ok: true,
			result: { kind: 'mutation', result: { status: 'done', speech: 'u_3 disabled.' } },
		});
		expect(rt.cached('r1')).toBeUndefined();
	});

	it('retain → evicts every result the server no longer lists', async () => {
		const rt = runtime();
		await rt.run(request('users-table', {}, 'r1'));
		await rt.run(request('users-table', {}, 'r2'));

		rt.retain(['r2']);

		expect(rt.cached('r1')).toBeUndefined();
		expect(rt.cached('r2')).toBeDefined();
	});

	it('report then describe → the description follows the reported data, generated action kept', async () => {
		const rt = runtime();
		await rt.run(request('users-table', {}));

		expect(rt.report('r1', ['Kofi', 'Ana', 'Mei'])).toBe(true);
		const described = rt.describe('r1');

		expect(rt.cached('r1')?.data).toEqual(['Kofi', 'Ana', 'Mei']);
		expect(described).toMatchObject({
			subtitle: '3 people',
			context: { rows: ['Kofi', 'Ana', 'Mei'] },
		});
		expect(described?.actions.map((a) => a.id)).toEqual(['next']);
	});

	it('a pane with text → the text in its load and in each report, so a live transcript stays current', async () => {
		const transcript = defineTool<NoFields, string[], Api>({
			name: 'session',
			load: async () => ['Started.'],
			describe: ({ data }) => ({ title: 'Session', context: {}, text: data.join('\n') }),
			component: () => null,
		});
		const rt = new ToolRuntime<Api>({
			tools: [transcript],
			roots: [],
			api: { users: async () => [] },
		});
		const reply = await rt.run(request('session', {}));

		expect(reply.outcome).toMatchObject({
			ok: true,
			result: { kind: 'view', result: { text: 'Started.' } },
		});
		rt.report('r1', ['Started.', 'Tests pass.']);
		expect(rt.describe('r1')?.text).toBe('Started.\nTests pass.');
	});

	it('a pane with observed lines → they are in its load and in each report, so the voice hears of what is new', async () => {
		const session = defineTool<NoFields, string[], Api>({
			name: 'session',
			load: async () => ['the totals are fixed'],
			describe: ({ data }) => ({ title: 'store-front', context: {}, observed: data }),
			component: () => null,
		});
		const rt = new ToolRuntime<Api>({
			tools: [session],
			roots: [],
			api: { users: async () => [] },
		});

		const loaded = await rt.run(request('session', {}));
		rt.report('r1', ['the totals are fixed', 'the tests pass']);

		expect(loaded.outcome).toMatchObject({
			ok: true,
			result: { result: { observed: ['the totals are fixed'] } },
		});
		expect(rt.describe('r1')).toMatchObject({
			observed: ['the totals are fixed', 'the tests pass'],
		});
	});

	it('describe with nothing reported → exactly what the load told the server', async () => {
		const rt = runtime();
		const reply = await rt.run(request('users-table', { role: 'admin' }));

		expect(reply.outcome as unknown).toEqual({
			ok: true,
			result: { kind: 'view', result: rt.describe('r1') },
		});
	});

	it('describe of a tool that redirects → no redirect: a report never navigates', async () => {
		const rt = new ToolRuntime<Api>({
			tools: [
				{ ...usersTable, redirect: () => ({ tool: 'users-table', args: { role: 'admin' } }) },
			],
			roots: [],
			api: { users: async () => ['Kofi'] },
		});
		const reply = await rt.run(request('users-table', {}));

		expect(reply.outcome).toMatchObject({
			result: { result: { redirect: { tool: 'users-table' } } },
		});
		expect(rt.describe('r1')).not.toHaveProperty('redirect');
	});

	it('reported data its describe turns into something the protocol refuses → refused, the old data stays', async () => {
		const rt = new ToolRuntime<Api>({
			tools: [
				{
					...usersTable,
					describe: (ctx) => ({
						...usersTable.describe(ctx),
						title: ctx.data.length > 1 ? (undefined as unknown as string) : 'Everyone',
					}),
				},
			],
			roots: [],
			api: { users: async () => ['Kofi'] },
		});
		await rt.run(request('users-table', {}));

		expect(rt.report('r1', ['Kofi', 'Ana'])).toBe(false);
		expect(rt.cached('r1')?.data).toEqual(['Kofi']);
	});

	it('report for a result that is gone → false, nothing to describe', () => {
		const rt = runtime();

		expect(rt.report('r9', ['Kofi'])).toBe(false);
		expect(rt.describe('r9')).toBeNull();
	});

	it('reported data its describe throws on → refused: the screen never shows what voice cannot be told', async () => {
		const rt = runtime();
		await rt.run(request('users-table', {}));

		expect(rt.report('r1', null)).toBe(false);
		expect(rt.cached('r1')?.data).toEqual(['Kofi', 'Ana']);
		expect(rt.describe('r1')).toMatchObject({ subtitle: '2 people' });
	});

	it('the manifest → every tool with its kind', () => {
		expect(runtime().manifest().tools).toEqual([
			{ name: 'users-table', kind: 'view' },
			{ name: 'disable', kind: 'mutation' },
		]);
	});
});
