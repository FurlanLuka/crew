import { describe, expect, it } from 'bun:test';
import { createFakeCrew } from '../../test/support/fake-crew.js';
import { worktree } from '../../test/support/reduce.js';
import { configureLog } from '../log.js';
import type { Input } from '../shared/protocol.js';
import type { TaskInfo, ToolInfo } from '../shared/tasks.js';
import { Store } from '../state/store.js';
import type { RunSetupCommand } from './api.js';
import { createTaskEffects } from './task-effects.js';

configureLog({ quiet: true });

const waitTick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('tools', () => {
	const tool = (name: string): ToolInfo => ({ id: name, name, prompt: `Run ${name}` });

	it('listed again with every worktree refresh: one added with crew tool add shows without a restart; an unchanged list is not sent again', async () => {
		let saved = [tool('review')];
		const dispatched: Input[] = [];
		const handle = createTaskEffects({
			runSetupCommand: async () => ({ kind: 'failed', reason: 'offline', error: 'unused' }),
			dispatch: (input) => dispatched.push(input),
			listTools: async () => saved,
		});

		await handle({ type: 'refresh_tools' });
		await handle({ type: 'refresh_worktrees' });
		saved = [...saved, tool('changelog')];
		await handle({ type: 'refresh_worktrees' });

		expect(dispatched).toEqual([
			{ type: 'tools', tools: [tool('review')] },
			{ type: 'tools', tools: [tool('review'), tool('changelog')] },
		]);
	});
});

describe('a report owed to another machine, across a server restart', () => {
	const STORE = 'store-front/main';
	const REMOTE = 'checkout-api/main';
	const CLOSED = '2026-10-02T11:30:00Z';
	const owed: TaskInfo = {
		n: 4,
		id: 'd4e5f6',
		title: 'Check the logs',
		status: 'done',
		summary: 'no errors',
		budget: { spent: 0 },
		rounds: { count: 1 },
		report: { to: `main:${STORE}`, pending: true },
		created: '2026-10-02T09:30:00Z',
		updated: CLOSED,
		closed: CLOSED,
	};

	// One crew server: its own store, its crew door. dropMark: it dies before marking the report.
	const startVoiceOS = (fake: ReturnType<typeof createFakeCrew>, { dropMark = false } = {}) => {
		const store = new Store();
		const runSetupCommand: RunSetupCommand = (machine, command) =>
			dropMark && command.type === 'task_set'
				? new Promise(() => undefined)
				: fake.runCrew(machine, command);

		store.onEffect(
			createTaskEffects({
				runSetupCommand,
				dispatch: (input) => store.dispatch(input),
				listTools: async () => [],
			}),
		);
		store.dispatch({
			type: 'machines',
			machines: [{ id: 'vm1', host: 'dev@vm1', name: 'Build box' }],
		});

		// What crew lists on each machine now, copied as a listing is.
		const list = () =>
			store.dispatch({
				type: 'worktrees',
				worktrees: [
					{ ...worktree(STORE), tasks: structuredClone(fake.machines.local?.tasks[STORE] ?? []) },
					{
						...worktree(`vm1:${REMOTE}`),
						tasks: structuredClone(fake.machines.vm1?.tasks[REMOTE] ?? []),
					},
				],
			});

		return { store, list };
	};

	const reportsOnMain = (fake: ReturnType<typeof createFakeCrew>) =>
		(fake.machines.local?.tasks[STORE] ?? []).filter((task) => task.about === `vm1:${REMOTE}#4`);

	it('left on the main before the restart, marked after it: one report, and nothing sent again', async () => {
		const fake = createFakeCrew({ seed: 'empty', remotes: ['vm1'] });
		fake.machines.vm1!.tasks[REMOTE] = [structuredClone(owed)];

		const before = startVoiceOS(fake, { dropMark: true });
		before.list();
		await waitTick();

		expect(reportsOnMain(fake)).toHaveLength(1);
		expect(fake.machines.vm1?.tasks[REMOTE]?.[0]?.report?.pending).toBe(true);

		// The restart: nothing in flight is remembered; crew's listing still shows the report owed.
		const after = startVoiceOS(fake);
		after.list();
		await waitTick();

		expect(reportsOnMain(fake)).toHaveLength(1);
		expect(reportsOnMain(fake)[0]).toMatchObject({
			title: `vm1:${REMOTE}#4: Check the logs`,
			status: 'done',
			summary: 'no errors',
		});
		expect(fake.machines.vm1?.tasks[REMOTE]?.[0]?.report?.pending).toBe(false);

		const adds = () => fake.calls.filter((call) => call.command.type === 'task_add').length;
		const added = adds();

		after.list();
		await waitTick();

		expect(adds()).toBe(added);
		expect(after.store.state.reportsInFlight).toEqual([]);
	});
});
