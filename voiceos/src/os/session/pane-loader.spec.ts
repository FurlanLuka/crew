import { describe, expect, it } from 'bun:test';
import type { Args, ToolRunResult } from '../../shared/os-protocol.js';
import type { BrowserLink, RunToolOutcome } from './browser-link.js';
import { PaneLoader, TURN_DEADLINE_MS, TurnDeadlines } from './pane-loader.js';
import { fakeClock, view } from '../test-support.js';

describe('TurnDeadlines', () => {
	it('a second run in the same turn → only what is left of the turn', () => {
		const clock = fakeClock(0);
		const deadlines = new TurnDeadlines({ now: clock.now });

		const first = deadlines.of('t1');
		clock.advance(20_000);
		const second = deadlines.of('t1');

		expect(first).toBe(TURN_DEADLINE_MS);
		expect(second).toBe(TURN_DEADLINE_MS);
		expect(second - clock.now()).toBe(TURN_DEADLINE_MS - 20_000);
	});

	it.each([
		['another turn', 't2'],
		['work outside any turn', null],
	] as const)('%s → a whole budget from now', (_name, turnId) => {
		const clock = fakeClock(0);
		const deadlines = new TurnDeadlines({ now: clock.now });
		deadlines.of('t1');
		clock.advance(20_000);

		expect(deadlines.of(turnId)).toBe(20_000 + TURN_DEADLINE_MS);
	});

	it('fresh → a whole budget whatever the turn has spent', () => {
		const clock = fakeClock(0);
		const deadlines = new TurnDeadlines({ now: clock.now, budgetMs: 100 });
		deadlines.of('t1');
		clock.advance(90);

		expect(deadlines.fresh()).toBe(190);
	});
});

/** A link that answers from a table and records the deadline each run was given. */
const fakeLink = (answers: Record<string, ToolRunResult | 'fail'>) => {
	const runs: { tool: string; args: Args; deadline: number | undefined }[] = [];
	const link: Pick<BrowserLink, 'run'> = {
		run: async ({ tool, args, deadline }): Promise<RunToolOutcome> => {
			runs.push({ tool, args, deadline });
			const answer = answers[tool];

			return answer && answer !== 'fail'
				? { ok: true, result: answer, ms: 1 }
				: { ok: false, code: 'LOAD_FAILED', message: 'failed', ms: 1 };
		},
	};

	return { link, runs };
};

const loaderWith = (
	answers: Record<string, ToolRunResult | 'fail'>,
	kinds: Record<string, 'view'> = {},
) => {
	const clock = fakeClock(0);
	const { link, runs } = fakeLink(answers);
	let id = 0;
	const loader = new PaneLoader({
		link,
		deadlines: new TurnDeadlines({ now: clock.now }),
		newResultId: () => `r${++id}`,
		kindOf: (tool) => kinds[tool] ?? null,
	});

	return { loader, runs, clock };
};

describe('PaneLoader.loadView', () => {
	it('a search with one match → the redirect target, one hop only', async () => {
		const { loader, runs } = loaderWith(
			{
				search: view({ redirect: { tool: 'profile', args: { id: 'u_3' } } }),
				profile: view({ title: 'Kofi', redirect: { tool: 'search', args: {} } }),
			},
			{ search: 'view', profile: 'view' },
		);

		const loaded = await loader.loadView({ tool: 'search', args: { q: 'Kofi' }, turnId: 't1' });

		expect(loaded).toMatchObject({
			ok: true,
			tool: 'profile',
			args: { id: 'u_3' },
			resultId: 'r2',
		});
		expect(runs.map((r) => r.tool)).toEqual(['search', 'profile']);
	});

	it('a redirect to a tool that is not a view here → the original result', async () => {
		const { loader } = loaderWith({ search: view({ redirect: { tool: 'save', args: {} } }) });

		const loaded = await loader.loadView({ tool: 'search', args: {}, turnId: 't1' });

		expect(loaded).toMatchObject({ ok: true, tool: 'search', resultId: 'r1' });
	});

	it('a mutation result where a view was expected → WRONG_KIND', async () => {
		const { loader } = loaderWith({
			save: { kind: 'mutation', result: { status: 'done', speech: 'Saved.' } },
		});

		expect(await loader.loadView({ tool: 'save', args: {}, turnId: 't1' })).toMatchObject({
			ok: false,
			code: 'WRONG_KIND',
		});
	});
});

describe('PaneLoader.refresh', () => {
	const pane = (id: string, tool: string) => ({
		id,
		tool,
		args: {},
		resultId: 'old',
		result: view().result as never,
		stale: false,
	});

	it('panes reloaded → a fresh result for each; one that fails → marked stale, never left showing old data', async () => {
		const { loader } = loaderWith({ table: view({ title: 'New' }), profile: 'fail' });

		const refreshes = await loader.refresh({
			panes: [pane('p1', 'table'), pane('p2', 'profile')],
			turnId: 't1',
		});

		expect(refreshes).toEqual([
			{
				paneId: 'p1',
				patch: { resultId: 'r1', result: expect.objectContaining({ title: 'New' }), stale: false },
			},
			{ paneId: 'p2', patch: { stale: true } },
		]);
	});

	it.each([
		['a recovery refresh', true, 30_000 + TURN_DEADLINE_MS],
		['an ordinary refresh', false, TURN_DEADLINE_MS],
	] as const)('%s late in the turn → deadline %p', async (_name, recovery, deadline) => {
		const { loader, runs, clock } = loaderWith({ table: view() });
		await loader.loadView({ tool: 'table', args: {}, turnId: 't1' });
		clock.advance(30_000);

		await loader.refresh({ panes: [pane('p1', 'table')], turnId: 't1', recovery });

		expect(runs.at(-1)?.deadline).toBe(deadline);
	});
});
