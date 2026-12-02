import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { createToolContext } from '../../test/support/tool-context.js';
import type { TaskInfo } from '../shared/tasks.js';
import type { State } from '../shared/protocol.js';
import { createSession } from '../state/reducer.js';
import { closeTask, handTask, newTask, openTask, runTool } from './tasks.js';

configureLog({ quiet: true });

const STORE = 'store-front/main';

const task = (n: number, title: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({
	n,
	id: `a1b2c${n}`,
	title,
	status: 'working',
	budget: { spent: 0 },
	rounds: { count: 1 },
	created: '2026-12-01T09:00:00Z',
	updated: '2026-12-01T09:00:00Z',
	...extra,
});

const TASKS: State['tasks'] = {
	[STORE]: [
		task(1, 'Slow checkout logs'),
		task(2, 'Logs rotation'),
		task(3, 'Old fixtures', { closed: '2026-12-01T10:00:00Z' }),
	],
};

const onScreen = (ref: string | null): Partial<State> => ({
	tasks: TASKS,
	view: ref ? { kind: 'session', ref } : { kind: 'active' },
});

const NAMED = { number: null, title: null, workstream: null };

describe('task tools', () => {
	it('new_task → task_add on the screen workstream (a task screen is its workstream), the words as body', () => {
		const { tools, actions } = createToolContext(onScreen(`${STORE}#1`));
		const result = newTask({
			state: tools.getState(),
			input: { title: 'Bump the SDK', workstream: null },
			toolContext: { ...tools, utterance: 'new task: bump the SDK' },
		});

		expect(result.reply).toBe('New task for store front main: Bump the SDK.');
		expect(actions).toEqual([
			{
				type: 'task_add',
				workstream: STORE,
				title: 'Bump the SDK',
				body: 'new task: bump the SDK',
			},
		]);
	});

	it('new_task "with the main session\'s context" → task_add with forkMain', () => {
		const { tools, actions } = createToolContext(onScreen(STORE));

		newTask({
			state: tools.getState(),
			input: { title: 'Split the cart', workstream: null, with_main_context: true },
			toolContext: tools,
		});

		expect(actions).toEqual([
			{
				type: 'task_add',
				workstream: STORE,
				title: 'Split the cart',
				body: 'Split the cart',
				forkMain: true,
			},
		]);
	});

	it('new_task for a workstream named → that one; on Active with none named → asks which', () => {
		const named = createToolContext(onScreen(STORE));
		newTask({
			state: named.tools.getState(),
			input: { title: 'Seed data', workstream: 'checkout api main' },
			toolContext: named.tools,
		});
		const home = createToolContext(onScreen(null));
		const result = newTask({
			state: home.tools.getState(),
			input: { title: 'Seed data', workstream: null },
			toolContext: home.tools,
		});

		expect(named.actions).toEqual([
			{ type: 'task_add', workstream: 'checkout-api/main', title: 'Seed data', body: 'Seed data' },
		]);
		expect(result.ok).toBe(false);
		expect(home.actions).toEqual([]);
	});

	it.each([
		['a number', { ...NAMED, number: 2 }, `${STORE}#2`],
		['words of its title', { ...NAMED, title: 'checkout logs' }, `${STORE}#1`],
		['neither, on its screen', NAMED, `${STORE}#1`],
	])('open_task by %s → that task on screen', (_how, input, ref) => {
		const { tools, actions } = createToolContext(onScreen(`${STORE}#1`));
		const state = tools.getState();

		// Each open task has its session, as the listing makes them.
		for (const n of [1, 2]) {
			state.sessions[`${STORE}#${n}`] = createSession({
				ref: `${STORE}#${n}`,
				label: `#${n}`,
				branch: '',
				cwd: '/w',
				dirs: [],
				isPinned: false,
			});
		}

		openTask({ state, input, toolContext: tools });

		expect(actions).toEqual([{ type: 'switch_view', view: { kind: 'session', ref } }]);
	});

	it.each([
		['words two titles share', { ...NAMED, title: 'logs' }, 'Several tasks match'],
		['a number it does not have', { ...NAMED, number: 9 }, 'has no task 9'],
		['neither, off a task screen', NAMED, 'No task on screen'],
	])('a task named by %s → asked which, nothing done', (_how, input, said) => {
		const { tools, actions } = createToolContext(onScreen(STORE));
		const result = handTask({ state: tools.getState(), input, toolContext: tools });

		expect(result.ok).toBe(false);
		expect(result.content).toContain(said);
		expect(actions).toEqual([]);
	});

	it('a number on Active → the one workstream with that open task; none has it → said, never silent', () => {
		const { tools } = createToolContext(onScreen(null));
		const open = (number: number) =>
			openTask({ state: tools.getState(), input: { ...NAMED, number }, toolContext: tools });

		// Found as store front's task 1, never asked about (with no session for it here, read as closed).
		expect(open(1).reply).toBe('Task 1 is closed.');
		expect(open(9)).toMatchObject({ ok: false, reply: 'No workstream has an open task 9.' });
	});

	it('close_task of a closed one → said so, nothing sent; hand_task → task_hand', () => {
		const { tools, actions } = createToolContext(onScreen(STORE));
		const closed = closeTask({
			state: tools.getState(),
			input: { ...NAMED, number: 3 },
			toolContext: tools,
		});
		const handed = handTask({
			state: tools.getState(),
			input: { ...NAMED, number: 1 },
			toolContext: tools,
		});

		expect(closed.reply).toBe('Task 3 is closed.');
		expect(handed.reply).toBe("Handed task 1 to store front main's main session.");
		expect(actions).toEqual([{ type: 'task_hand', ref: `${STORE}#1` }]);
	});

	it('run_tool: an unknown name lists the tools; an exact name wins over one that holds it', () => {
		const tools = [
			{ id: 't1', name: 'Review', prompt: 'Review it.' },
			{ id: 't2', name: 'Review deep', prompt: 'Review it deeply.' },
		];
		const context = createToolContext({ ...onScreen(STORE), tools });
		const unknown = runTool({
			state: context.tools.getState(),
			input: { tool: 'changelog', where: null, workstream: null },
			toolContext: context.tools,
		});
		runTool({
			state: context.tools.getState(),
			input: { tool: 'review', where: null, workstream: null },
			toolContext: context.tools,
		});

		expect(unknown.content).toContain('The tools: Review, Review deep.');
		expect(context.actions).toEqual([
			{ type: 'tool_run', toolId: 't1', where: 'main', workstream: STORE },
		]);
	});
});
