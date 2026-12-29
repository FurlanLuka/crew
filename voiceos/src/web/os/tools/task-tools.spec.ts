import { describe, expect, it } from 'bun:test';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import { task } from '../spec-fixtures.js';
import { TOOL } from '../../../shared/os-tools.js';
import { isAskedFor } from '../../../os/rules/asked-for.js';
import { ROOT, rootsFor } from './registry.js';
import { sessionActions, toSessionPaneData } from './session-tools.js';
import {
	closeNowActions,
	closeTasks,
	closeTasksActions,
	describeCloseOutcomes,
	describeCloseTasks,
	stillOpen,
	toCloseData,
} from './task-tools.js';
import { OPEN_BY_REF } from './session-tools.js';
import { byId, click, ids, main, overview, WORKSTREAM } from './tool-fixtures.js';

const SAID = 'the cart totals are off when a coupon is used';
const NOW = Date.parse('2026-12-09T15:00:00Z');
const FRONT = WORKSTREAM.ref;
const OTHER = { ...WORKSTREAM, ref: 'store-api/main', label: 'store-api' };

const TASKS = [
	task(2, {
		title: 'Cart totals',
		status: 'done',
		isHanded: true,
		created: '2026-12-01T09:00:00Z',
	}),
	task(4, { title: 'Checkout retry', status: 'needs_you', isHanded: true }),
	task(5, {
		title: 'Price cache',
		status: 'working',
		isRunning: true,
		created: '2026-12-09T09:00:00Z',
	}),
	task(1, {
		ref: 'store-api/main#1',
		workstream: 'store-api/main',
		title: 'Order export',
		isHanded: true,
	}),
];

describe('the Close tasks card', () => {
	it('handed over on the workstream on screen → asks with the count and the numbers', () => {
		const data = toCloseData(
			{ workstream: FRONT, status: 'handed over' },
			TASKS,
			[WORKSTREAM, OTHER],
			NOW,
		);

		expect(data.matches.map((each) => each.n)).toEqual([2, 4]);
		expect(describeCloseTasks(data).speech).toBe(
			'Close 2 tasks (#2, #4)? Their copies go to the trash; their branches are kept if unmerged. Say yes to close them.',
		);
	});

	it('one task by number → its number, title and what happens to its copy', () => {
		const data = toCloseData({ workstream: FRONT, task: '4' }, TASKS, [WORKSTREAM], NOW);

		expect(describeCloseTasks(data).speech).toBe(
			'Close task #4 Checkout retry? Its copy goes to the trash; its branch is kept if unmerged. Say yes to close it.',
		);
	});

	it('the same workstream on two machines → its ref names one, its label asks', () => {
		const there = { ...WORKSTREAM, ref: `vm1:${FRONT}` };
		const tasks = [...TASKS, task(4, { ref: `vm1:${FRONT}#4`, workstream: `vm1:${FRONT}` })];
		const close = (named: string) =>
			toCloseData({ named, task: '4' }, tasks, [WORKSTREAM, there], NOW);

		expect(close(FRONT).matches.map((each) => each.ref)).toEqual([`${FRONT}#4`]);
		expect(close(there.ref).matches.map((each) => each.ref)).toEqual([`vm1:${FRONT}#4`]);
		expect(close(WORKSTREAM.label).problem).toContain('say which');
	});

	it('what it asked about closed meanwhile → no longer asked; one that came since → never added', () => {
		const data = toCloseData(
			{ workstream: FRONT, status: 'handed over' },
			TASKS,
			[WORKSTREAM],
			NOW,
		);
		const [cart, retry] = data.matches;
		const later = task(9, { isHanded: true });

		if (!cart || !retry) {
			throw new Error('two tasks to close');
		}

		expect(stillOpen(data, [...TASKS, later])).toBe(data);
		expect(stillOpen(data, [{ ...cart, isClosed: true }, retry, later]).matches).toEqual([retry]);

		const none = stillOpen(data, []);

		expect(none.matches).toEqual([]);
		expect(
			closeTasksActions(none, { workstream: FRONT }).some((each) => each && each.reply === 'yes'),
		).toBe(false);
	});

	it('every workstream, or one named; an age read', () => {
		expect(
			toCloseData({ status: 'handed over' }, TASKS, [WORKSTREAM, OTHER], NOW).matches.map(
				(each) => each.ref,
			),
		).toEqual(['store-api/main#1', 'store-front/main#2', 'store-front/main#4']);
		expect(
			toCloseData({ named: 'store-api' }, TASKS, [WORKSTREAM, OTHER], NOW).matches.map(
				(each) => each.ref,
			),
		).toEqual(['store-api/main#1']);
		expect(
			toCloseData(
				{ workstream: FRONT, olderThan: 'yesterday' },
				TASKS,
				[WORKSTREAM],
				NOW,
			).matches.map((each) => each.n),
		).toEqual([2, 4]);
	});

	it('nothing matches, a name or an age it cannot read → said, nothing to close', () => {
		const none = toCloseData(
			{ workstream: FRONT, status: 'not started' },
			TASKS,
			[WORKSTREAM],
			NOW,
		);

		expect(describeCloseTasks(none).speech).toBe('No not-started tasks in store-front to close.');
		expect(ids(closeTasksActions(none, { workstream: FRONT }))).toEqual([
			'keep',
			'refilter',
			...Object.values(OPEN_BY_REF),
		]);
		expect(
			describeCloseTasks(toCloseData({ named: 'billing' }, TASKS, [WORKSTREAM], NOW)).speech,
		).toBe('No workstream is called billing.');
		expect(
			describeCloseTasks(toCloseData({ olderThan: 'a while' }, TASKS, [WORKSTREAM], NOW)).speech,
		).toStartWith("I can't read “a while” as an age.");
	});

	it('its yes closes exactly what it lists; its no goes back to the tasks', () => {
		const data = toCloseData(
			{ workstream: FRONT, status: 'handed over' },
			TASKS,
			[WORKSTREAM],
			NOW,
		);
		const actions = closeTasksActions(data, { workstream: FRONT });

		expect(ids(actions)).toEqual([
			'close_listed',
			'keep',
			'refilter',
			...Object.values(OPEN_BY_REF),
		]);
		expect(byId(actions, 'close_listed')).toMatchObject({
			label: 'Yes, close them',
			tool: 'close-listed-tasks',
			args: {
				tasks: [
					{ ref: 'store-front/main#2', n: 2 },
					{ ref: 'store-front/main#4', n: 4 },
				],
			},
		});
		expect(byId(actions, 'close_listed').reply).toBe('yes');
		expect(byId(actions, 'keep')).toMatchObject({
			tool: TOOL.workstreamTasks,
			args: { workstream: FRONT },
			reply: 'no',
		});
		// Asked about every workstream: there is no one card to go back to.
		expect(byId(closeTasksActions(data, {}), 'keep').tool).toBe('@close');
	});

	it('one number in two workstreams → asks which, and no yes closes both', () => {
		const both = [...TASKS, task(1, { title: 'Late events' })];
		const data = toCloseData({ task: '1' }, both, [WORKSTREAM, OTHER], NOW);
		const actions = closeTasksActions(data, {});

		expect(describeCloseTasks(data).speech).toBe(
			'Task #1 is in store-api/main and store-front/main. Which one?',
		);
		expect(ids(actions)).toEqual([
			'close_one:store-api/main#1',
			'close_one:store-front/main#1',
			'keep',
			'refilter',
			...Object.values(OPEN_BY_REF),
		]);
		expect(byId(actions, 'close_one:store-front/main#1')).toMatchObject({
			args: { tasks: [{ ref: 'store-front/main#1', n: 1 }], workstream: FRONT },
		});
		expect(byId(actions, 'close_one:store-front/main#1').confirm).toContain('Late events');
	});

	it('a number already closed → said', () => {
		const data = toCloseData(
			{ workstream: FRONT, task: '7' },
			[...TASKS, task(7, { isClosed: true })],
			[WORKSTREAM],
			NOW,
		);

		expect(describeCloseTasks(data).speech).toBe('Task #7 is already closed.');
	});
});

describe('closing them', () => {
	it('each through the task close path, one after another; a refusal is said and the rest close', async () => {
		const paths: string[] = [];
		const api = {
			act: async (_method: HttpMethod, path: string): Promise<ActResult> => {
				paths.push(path);

				return path.includes('%234')
					? {
							ok: false,
							status: 409,
							code: 'TASK_CLOSED',
							message: 'Task store-front/main#4 is closed.',
						}
					: { ok: true, isQueued: false };
			},
		} as unknown as OsClient;
		const run = closeTasks.run as (ctx: unknown) => Promise<unknown>;
		const result = await run({
			fields: {
				tasks: [
					{ ref: 'store-front/main#2', n: 2 },
					{ ref: 'store-front/main#4', n: 4 },
				],
			},
			api,
		});

		expect(paths).toEqual([
			'/tasks/store-front%2Fmain%232/close',
			'/tasks/store-front%2Fmain%234/close',
		]);
		expect(result).toEqual({
			status: 'done',
			speech: 'Closed 1 task. #4 was refused: Task store-front/main#4 is closed.',
			toast: 'Closed 1 task. #4 was refused: Task store-front/main#4 is closed.',
		});
	});

	it('asked from one workstream → its tasks are back; none closed → the question stays', async () => {
		const run = closeTasks.run as (ctx: unknown) => Promise<unknown>;
		const close = (result: ActResult) =>
			run({
				fields: { tasks: [{ ref: 'store-front/main#2', n: 2 }], workstream: FRONT },
				api: { act: async () => result },
			});

		expect(await close({ ok: true, isQueued: false })).toMatchObject({
			status: 'done',
			open: { tool: TOOL.workstreamTasks, args: { workstream: FRONT } },
		});
		expect(
			await close({ ok: false, status: 409, code: 'TASK_CLOSED', message: 'It is closed.' }),
		).not.toHaveProperty('open');
	});

	it('every one refused → a conflict, said', () =>
		expect(
			describeCloseOutcomes([{ ref: 'a#1', n: 1, ok: false, reason: 'it is running.' }]),
		).toEqual({
			status: 'conflict',
			speech: '#1 was refused: it is running.',
		}));
});

describe('“close task 4”, said alone', () => {
	const actions = closeNowActions(TASKS, `${FRONT}#4`);

	it('one per task that is not at work, never a model’s pick', () => {
		expect(ids(actions)).toEqual([
			`close_now:${FRONT}#2`,
			`close_now:${FRONT}#4`,
			'close_now:store-api/main#1',
		]);
		expect(byId(actions, `close_now:${FRONT}#4`).exact).toEqual({
			words: [
				...['close task 4', 'close task number 4', 'close task four', 'close task number four'],
				...['delete task 4', 'delete task number 4', 'delete task four', 'delete task number four'],
			],
			isOnly: true,
		});
	});

	it('closed with its number and name said; its own card gives way to the main session', async () => {
		const { result, acts } = await click(byId(actions, `close_now:${FRONT}#4`));

		expect(acts).toEqual([{ method: 'POST', path: '/tasks/store-front%2Fmain%234/close' }]);
		expect(result).toMatchObject({
			speech: 'Closed task #4 Checkout retry.',
			open: { tool: TOOL.session, args: { ref: FRONT } },
		});
		expect((await click(byId(actions, `close_now:${FRONT}#2`))).result).not.toHaveProperty('open');
	});
});

describe('the voice actions', () => {
	it("a session card → add a task and close its workstream's tasks, the card beside", () => {
		const actions = sessionActions(toSessionPaneData(main, overview()));

		expect(byId(actions, 'new_task')).toMatchObject({
			label: 'Add a task',
			args: { workstream: FRONT, label: 'store-front' },
			params: {
				words: { type: 'text', verbatim: true, question: 'What should the task do?' },
				title: { type: 'text', names: 'words' },
			},
			confirm: 'Add a task to store-front: {title}?',
		});
		expect(byId(actions, 'close_tasks')).toMatchObject({
			tool: TOOL.closeTasks,
			placement: 'beside',
			args: { workstream: FRONT },
		});
		expect(Object.keys(byId(actions, 'close_tasks').params)).toEqual([
			'task',
			'status',
			'olderThan',
		]);
		// "close this" closes the card: no task action's label reads like it.
		expect(actions.filter((each) => each && /^close this$/i.test(each.label))).toEqual([]);
	});

	it('either way to add a task → only when asked for in so many words', () => {
		const actions = [
			byId(sessionActions(toSessionPaneData(main, overview())), 'new_task'),
			byId(rootsFor(null), ROOT.newTask),
		];

		for (const add of actions) {
			for (const text of [
				'new task: fix the totals',
				'I want to create a new task',
				'add a task to store-api to backfill the payments',
				'can you create a quick task for that',
			]) {
				expect(isAskedFor(add, text)).toBe(true);
			}

			expect(
				isAskedFor(
					add,
					"Okay, can you use Solo to also add the, uh, what's currently blocking them?",
				),
			).toBe(false);
		}

		expect(actions[1]).toMatchObject({
			confirm: 'Add a task to {named}: {title}?',
			params: {
				named: { question: 'In which workstream?' },
				words: { question: 'What should the task do?' },
				title: { names: 'words' },
			},
		});
	});

	it('the roots → a task added to a workstream named; a close from anywhere takes a name', async () => {
		const add = byId(rootsFor(null), ROOT.newTask);
		const { result, acts } = await click(add, {
			reads: { workstreams: { workstreams: [WORKSTREAM, OTHER] } },
			given: { named: 'store-api', words: SAID, title: 'Fix coupon totals' },
		});

		expect(acts).toEqual([
			{
				method: 'POST',
				path: '/tasks',
				body: { workstream: 'store-api/main', title: 'Fix coupon totals', body: SAID },
			},
		]);
		expect(result).toMatchObject({
			status: 'done',
			speech: 'Added a task to store-api: Fix coupon totals. It waits until you start it.',
		});
		expect(Object.keys(byId(rootsFor(null), ROOT.closeTasks).params)).toEqual([
			'task',
			'status',
			'olderThan',
			'named',
		]);
	});

	it('a task whose name is all of its words → added with no body, said with its name, never started', async () => {
		const { result, acts } = await click(
			byId(sessionActions(toSessionPaneData(main, overview())), 'new_task'),
			{
				given: { words: 'fix the cart totals.', title: 'fix the cart totals' },
			},
		);

		expect(acts).toEqual([
			{ method: 'POST', path: '/tasks', body: { workstream: FRONT, title: 'fix the cart totals' } },
		]);
		expect(result).toMatchObject({
			speech: 'Added a task to store-front: fix the cart totals. It waits until you start it.',
		});
	});
});
