// Tasks and tools by voice, heard end to end: the real store, kernel, router and voice, the model
// scripted. What crew is asked to do is the commands the reducer sent; nothing runs them here.
import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { createConversation, reply, toolUse } from '../../test/support/conversation.js';
import type { TaskInfo, ToolInfo } from '../shared/tasks.js';
import type { Effect } from '../state/reducer.js';

configureLog({ quiet: true });

const REFS = ['store-front/main', 'checkout-api/main'];
const STORE = 'store-front/main';

const task = (n: number, title: string): TaskInfo => ({
	n,
	id: `a1b2c${n}`,
	title,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T09:00:00Z',
	updated: '2026-12-01T09:00:00Z',
});

const REVIEW: ToolInfo = { id: 't1', name: 'Review', prompt: 'Review the open PR.', last: 'task' };

describe('tasks and tools by voice', () => {
	it('"make a task to …" → a task in the workstream on screen, the words as its body; once listed, "open task 1" shows it', async () => {
		const convo = createConversation({ refs: REFS, view: STORE });
		await convo.startSessions(STORE);
		const said = 'make a task to look at the slow checkout logs';

		convo.script([
			toolUse('t1', 'new_task', { title: 'Look at the slow checkout logs', workstream: null }),
		]);
		await convo.say(said);

		expect(convo.heard).toEqual([
			`> ${said}`,
			'New task for store front, main: Look at the slow checkout logs.',
		]);
		expect(convo.crewCommands).toEqual([
			{ type: 'task_add', ref: STORE, title: 'Look at the slow checkout logs', body: said },
		]);

		// crew's next listing has it: the kernel reads it, and "task 1" names it.
		convo.store.dispatch({
			type: 'worktrees',
			worktrees: REFS.map((ref) => ({
				ref,
				label: ref,
				branch: '',
				cwd: `/w/${ref}`,
				dirs: [],
				isPinned: false,
				root: `/w/${ref}`,
				...(ref === STORE ? { tasks: [task(1, 'Look at the slow checkout logs')] } : {}),
			})),
		});
		convo.script([toolUse('t2', 'open_task', { number: 1, title: null, workstream: null })]);
		await convo.say('open task one');

		expect(convo.kernelSaw()).toContain(
			'Tasks of store-front/main: #1 Look at the slow checkout logs (Not started).',
		);
		expect(convo.store.state.view).toEqual({ kind: 'session', ref: `${STORE}#1` });
		expect(convo.heard.at(-1)).toBe('Task 1: Look at the slow checkout logs.');
	});

	// crew's answer to the last command the reducer sent, as task-effects reports it.
	const answerCrew = async (
		convo: ReturnType<typeof createConversation>,
		effects: Effect[],
		answer: { ok: boolean; error?: string },
	) => {
		const effect = effects.at(-1);

		if (effect?.type !== 'crew_task') {
			throw new Error('no crew command');
		}

		convo.store.dispatch({
			type: 'crew_task_done',
			id: effect.id,
			ref: effect.ref,
			ok: answer.ok,
			stdout: '',
			error: answer.error ?? null,
			next: effect.next,
		});
		await convo.listen();
	};

	const crewEffects = (convo: ReturnType<typeof createConversation>) => {
		const effects: Effect[] = [];

		convo.store.onEffect((effect) => {
			if (effect.type === 'crew_task' || effect.type === 'worker_stop') {
				effects.push(effect);
			}
		});

		return effects;
	};

	it('"close task 2" → crew closes that task; "Closed" said only once crew has; the other stays', async () => {
		const convo = createConversation({
			refs: REFS,
			view: STORE,
			tasks: { [STORE]: [task(1, 'Bump the SDK'), task(2, 'Clean up the fixtures')] },
		});
		const effects = crewEffects(convo);
		await convo.startSessions(STORE);

		convo.script([toolUse('t1', 'close_task', { number: 2, title: null, workstream: null })]);
		await convo.say('close task 2');

		expect(convo.kernelSaw()).toContain(
			'Tasks of store-front/main: #1 Bump the SDK (Not started); #2 Clean up the fixtures (Not started).',
		);
		expect(convo.heard).toEqual(['> close task 2', 'Closing task 2.']);
		expect(convo.crewCommands).toEqual([{ type: 'task_close', ref: `${STORE}#2` }]);

		await answerCrew(convo, effects, { ok: true });

		expect(convo.heard.at(-1)).toBe('Closed task 2: Clean up the fixtures.');
	});

	it('"close task 2" refused by crew → said why, never "Closed"', async () => {
		const convo = createConversation({
			refs: REFS,
			view: STORE,
			tasks: { [STORE]: [task(2, 'Clean up the fixtures')] },
		});
		const effects = crewEffects(convo);
		await convo.startSessions(STORE);

		convo.script([toolUse('t1', 'close_task', { number: 2, title: null, workstream: null })]);
		await convo.say('close task 2');
		await answerCrew(convo, effects, { ok: false, error: 'task file locked' });

		expect(convo.heard).toEqual([
			'> close task 2',
			'Closing task 2.',
			'Task 2 is not closed: task file locked.',
		]);
	});

	it('"close it anyway" → its agent stopped first, crew closes it once the run is released, then "Closed"', async () => {
		const convo = createConversation({
			refs: REFS,
			view: STORE,
			tasks: { [STORE]: [task(2, 'Clean up the fixtures')] },
		});
		const effects = crewEffects(convo);
		await convo.startSessions(STORE, `${STORE}#2`);
		convo.store.dispatch({ type: 'turn_started', ref: `${STORE}#2` });

		convo.script([
			toolUse('t1', 'close_task', { number: 2, title: null, workstream: null, force: true }),
		]);
		await convo.say('close it anyway');

		expect(convo.heard.at(-1)).toBe('Stopping task 2, then closing it.');
		expect(effects).toEqual([{ type: 'worker_stop', ref: `${STORE}#2` }]);
		expect(convo.crewCommands).toEqual([]);

		// The manager released its claim: now crew may close it.
		convo.store.dispatch({ type: 'task_released', ref: `${STORE}#2` });
		await convo.listen();

		expect(convo.crewCommands).toEqual([{ type: 'task_close', ref: `${STORE}#2` }]);

		await answerCrew(convo, effects, { ok: true });

		expect(convo.heard.at(-1)).toBe('Closed task 2: Clean up the fixtures.');
	});

	it('"close this task" naming another workstream on a task\'s screen → asked which, never the one on screen', async () => {
		const convo = createConversation({
			refs: REFS,
			view: `${STORE}#2`,
			tasks: {
				[STORE]: [task(2, 'Clean up the fixtures')],
				'checkout-api/main': [task(1, 'Retry the webhook')],
			},
		});
		await convo.startSessions(STORE);

		convo.script(
			[
				toolUse('t1', 'close_task', {
					number: null,
					title: null,
					workstream: 'checkout api',
				}),
			],
			[reply('Which of its tasks?')],
		);
		await convo.say('close the checkout api task');

		// The task on screen is store-front's: never closed for words about checkout api.
		expect(convo.crewCommands).toEqual([]);
		expect(convo.heard).toEqual(['> close the checkout api task', 'Which of its tasks?']);
	});

	it('"close the fixtures task" while it works → asked first; nothing closed', async () => {
		const convo = createConversation({
			refs: REFS,
			view: STORE,
			tasks: { [STORE]: [task(2, 'Clean up the fixtures')] },
		});
		await convo.startSessions(STORE, `${STORE}#2`);
		convo.store.dispatch({ type: 'turn_started', ref: `${STORE}#2` });
		expect(convo.store.state.sessions[`${STORE}#2`]?.status).toBe('running');

		convo.script([
			toolUse('t1', 'close_task', { number: null, title: 'fixtures', workstream: null }),
		]);
		await convo.say('close the fixtures task');

		expect(convo.crewCommands).toEqual([]);
	});

	it('"run review" → where it ran last (a new task); "run review in the main session" → the main session gets its prompt', async () => {
		const convo = createConversation({ refs: REFS, view: STORE, tools: [REVIEW] });
		await convo.startSessions(STORE);
		const sends: Effect[] = [];
		convo.store.onEffect((effect) => {
			if (effect.type === 'worker_send') {
				sends.push(effect);
			}
		});

		convo.script([toolUse('t1', 'run_tool', { tool: 'review', where: null, workstream: null })]);
		await convo.say('run review');

		expect(convo.kernelSaw()).toContain('Tools: Review.');
		expect(convo.heard).toEqual([
			'> run review',
			'Running Review as a new task in store front, main.',
		]);
		expect(convo.crewCommands).toEqual([
			{ type: 'task_add', ref: STORE, title: 'Review', body: 'Review the open PR.' },
			{ type: 'tool_set', id: 't1', last: 'task' },
		]);

		convo.script([toolUse('t2', 'run_tool', { tool: 'review', where: 'main', workstream: null })]);
		await convo.say('run review in the main session');

		expect(convo.heard.at(-1)).toBe("Running Review in store front, main's main session.");
		expect(sends).toEqual([
			expect.objectContaining({ type: 'worker_send', ref: STORE, text: 'Review the open PR.' }),
		]);
		expect(convo.crewCommands.at(-1)).toEqual({ type: 'tool_set', id: 't1', last: 'main' });
	});

	it('words on a task\'s screen → its agent gets them and starts; never "Activate it?"', async () => {
		const convo = createConversation({
			refs: REFS,
			view: `${STORE}#1`,
			tasks: { [STORE]: [task(1, 'Bump the SDK')] },
		});
		const effects: Effect[] = [];
		convo.store.onEffect((effect) => {
			effects.push(effect);
		});

		convo.script([toolUse('t1', 'forward', { kind: 'instruction', my_notes: false })]);
		await convo.say('use the minor release, not the major one');

		expect(convo.kernelSaw()).toContain('a task of the workstream store-front/main');
		expect(convo.store.state.switchOffer).toBeNull();
		expect(effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: `${STORE}#1` }),
		);
	});
});
