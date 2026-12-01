// Tasks and tools by voice, heard end to end: the real store, kernel, router and voice, the model
// scripted. What crew is asked to do is the commands the reducer sent; nothing runs them here.
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
			'New task for store front main: Look at the slow checkout logs.',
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

	it('"close this task" on its screen → once crew lists it gone, the workstream\'s main session is on screen, never Home', async () => {
		const convo = createConversation({
			refs: REFS,
			view: `${STORE}#2`,
			tasks: { [STORE]: [task(2, 'Clean up the fixtures')] },
		});
		const effects = crewEffects(convo);

		convo.script([toolUse('t1', 'close_task', { number: null, title: null, workstream: null })]);
		await convo.say('close this task');
		await answerCrew(convo, effects, { ok: true });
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
				tasks: [],
			})),
		});

		expect(convo.store.state.view).toEqual({ kind: 'session', ref: STORE, from: 'active' });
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
			'Running Review as a new task in store front main.',
		]);
		expect(convo.crewCommands).toEqual([
			{ type: 'task_add', ref: STORE, title: 'Review', body: 'Review the open PR.' },
			{ type: 'tool_set', id: 't1', last: 'task' },
		]);

		convo.script([toolUse('t2', 'run_tool', { tool: 'review', where: 'main', workstream: null })]);
		await convo.say('run review in the main session');

		expect(convo.heard.at(-1)).toBe("Running Review in store front main's main session.");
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

describe('naming a task by voice', () => {
	const QA = 'qa/main';
	const WORKSTREAMS = [STORE, QA, 'checkout-api/main'];

	it('"open task 7" on Home, one workstream has it → that task opens; the kernel saw every active workstream\'s tasks', async () => {
		const convo = createConversation({
			refs: WORKSTREAMS,
			view: null,
			tasks: { [STORE]: [task(1, 'Bump the SDK')], [QA]: [task(7, 'Check the pwd page')] },
		});

		convo.script([toolUse('t1', 'open_task', { number: 7, title: null, workstream: null })]);
		await convo.say('open task 7');

		expect(convo.kernelSaw()).toContain(
			'Open tasks by workstream: qa/main #7 Check the pwd page; store-front/main #1 Bump the SDK.',
		);
		expect(convo.store.state.view).toEqual({ kind: 'session', ref: `${QA}#7` });
		expect(convo.heard.at(-1)).toBe('Task 7: Check the pwd page.');
	});

	it('"open task 7" on Home, two workstreams have one → "Task 7 of which workstream: …?", nothing opened', async () => {
		const convo = createConversation({
			refs: WORKSTREAMS,
			view: null,
			tasks: { [STORE]: [task(7, 'Bump the SDK')], [QA]: [task(7, 'Check the pwd page')] },
		});

		convo.script([toolUse('t1', 'open_task', { number: 7, title: null, workstream: null })]);
		await convo.say('open task 7');

		expect(convo.heard).toEqual([
			'> open task 7',
			'Task 7 of which workstream: store front main or qa main?',
		]);
		expect(convo.store.state.view.kind).not.toBe('session');
	});

	it('"open task 7" on Home, none has it → said so, never silence', async () => {
		const convo = createConversation({ refs: WORKSTREAMS, view: null });

		convo.script([toolUse('t1', 'open_task', { number: 7, title: null, workstream: null })]);
		await convo.say('open task 7');

		expect(convo.heard).toEqual(['> open task 7', 'No workstream has an open task 7.']);
	});

	it.each(['qa main', 'in qa main', 'qa/main', 'qa', "qa main's", 'the qa main workstream'])(
		'"open task 7 in …" with the workstream said as %p → qa main\'s task 7',
		async (said) => {
			const convo = createConversation({
				refs: WORKSTREAMS,
				view: STORE,
				tasks: { [STORE]: [task(7, 'Bump the SDK')], [QA]: [task(7, 'Check the pwd page')] },
			});
			await convo.startSessions(STORE);

			convo.script([toolUse('t1', 'open_task', { number: 7, title: null, workstream: said })]);
			await convo.say(`open task 7 in ${said}`);

			expect(convo.store.state.view).toEqual({ kind: 'session', ref: `${QA}#7` });
		},
	);

	it('a project said alone with two workstreams → asked which of them', async () => {
		const convo = createConversation({
			refs: [...WORKSTREAMS, 'qa/wrk1'],
			view: STORE,
			tasks: { [QA]: [task(7, 'Check the pwd page')] },
		});
		await convo.startSessions(STORE);

		convo.script([toolUse('t1', 'open_task', { number: 7, title: null, workstream: 'qa' })]);
		await convo.say('open task 7 in qa');

		expect(convo.heard.at(-1)).toBe("Which of qa's workstreams: qa main or qa work 1?");
	});

	it.each(['here', 'this one', 'the main session', 'in the main session'])(
		"%p on a task's screen → the workstream on screen",
		async (said) => {
			const convo = createConversation({
				refs: WORKSTREAMS,
				view: `${QA}#7`,
				tasks: { [QA]: [task(7, 'Check the pwd page'), task(8, 'Tidy the logs')] },
				tools: [REVIEW],
			});

			convo.script([toolUse('t1', 'open_task', { number: 8, title: null, workstream: said })]);
			await convo.say(`open task 8 ${said}`);

			expect(convo.store.state.view).toEqual({ kind: 'session', ref: `${QA}#8` });

			convo.script([
				toolUse('t2', 'run_tool', { tool: 'review', where: 'main', workstream: said }),
			]);
			await convo.say(`run review ${said}`);

			expect(convo.heard.at(-1)).toBe("Running Review in qa main's main session.");
		},
	);

	describe('the kernel passing the project alone ("qa")', () => {
		const LOGS: ToolInfo = { id: 't2', name: 'Logs', prompt: 'Show the logs.', last: 'main' };
		const QA_REFS = [STORE, QA, 'qa/three'];

		it('"open task 8 in qa main" on Home → the workstream the words named, never asked', async () => {
			const convo = createConversation({
				refs: QA_REFS,
				view: null,
				tasks: { [QA]: [task(8, 'Check the pwd page')], 'qa/three': [task(8, 'Other')] },
			});

			convo.script([toolUse('t1', 'open_task', { number: 8, title: null, workstream: 'qa' })]);
			await convo.say('open task 8 in qa main');

			expect(convo.store.state.view).toEqual({ kind: 'session', ref: `${QA}#8` });
		});

		it('"Voice OS, run the Logs tool here" on qa main → qa main, the one on screen', async () => {
			const convo = createConversation({ refs: QA_REFS, view: QA, tools: [LOGS] });
			await convo.startSessions(QA);

			convo.script([toolUse('t1', 'run_tool', { tool: 'logs', where: null, workstream: 'qa' })]);
			await convo.say('Voice OS, run the Logs tool here');

			expect(convo.heard.at(-1)).toBe("Running Logs in qa main's main session.");
		});

		it('"run the Logs tool here" on another project\'s screen → here wins over the project passed', async () => {
			const convo = createConversation({ refs: QA_REFS, view: STORE, tools: [LOGS] });
			await convo.startSessions(STORE);

			convo.script([toolUse('t1', 'run_tool', { tool: 'logs', where: null, workstream: 'qa' })]);
			await convo.say('run the Logs tool here');

			expect(convo.heard.at(-1)).toBe("Running Logs in store front main's main session.");
		});

		it('"open task 8 in qa" on Home, nothing more said → asked which of qa\'s workstreams', async () => {
			const convo = createConversation({
				refs: QA_REFS,
				view: null,
				tasks: { [QA]: [task(8, 'Check the pwd page')] },
			});

			convo.script([toolUse('t1', 'open_task', { number: 8, title: null, workstream: 'qa' })]);
			await convo.say('open task 8 in qa');

			expect(convo.heard.at(-1)).toBe("Which of qa's workstreams: qa main or qa three?");
		});
	});

	it('out of steps on a tool call → what did not work is said, never the filler between steps', async () => {
		const convo = createConversation({ refs: WORKSTREAMS, view: null });
		const attempt = (id: string, workstream: string) =>
			toolUse(id, 'open_task', { number: 3, title: null, workstream });

		convo.script(
			[attempt('t1', 'billing')],
			[attempt('t2', 'billing main')],
			[attempt('t3', 'billing api')],
			[reply('Let me check the other workstreams…'), attempt('t4', 'the billing one')],
			[reply('There is no billing workstream.')],
		);
		await convo.say('open task 3 in billing');

		expect(convo.heard).toEqual(['> open task 3 in billing', 'There is no billing workstream.']);
	});

	it('each task tool call is logged with its input and why it was refused', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'voiceos-tasks-log-')), 'voiceos.log');
		configureLog({ file, quiet: true });
		const convo = createConversation({ refs: WORKSTREAMS, view: null });

		try {
			convo.script([toolUse('t1', 'open_task', { number: 7, title: null, workstream: 'billing' })]);
			await convo.say('open task 7 in billing');
		} finally {
			configureLog({ quiet: true });
		}

		const line = readFileSync(file, 'utf8')
			.split('\n')
			.find((logged) => logged.includes('"msg":"open_task"'));

		expect(line).toContain('"cat":"tools"');
		expect(line).toContain('"workstream":"billing"');
		// The kernel's own line for the call carries its input and why it was refused too.
		const kernelLine = readFileSync(file, 'utf8')
			.split('\n')
			.find((logged) => logged.includes('"msg":"tool"') && logged.includes('open_task'));

		expect(kernelLine).toContain('"input":{"number":7');
		expect(kernelLine).toContain('"refused":"No workstream');
		expect(line).toContain('No workstream \\"billing\\"');
	});
});
