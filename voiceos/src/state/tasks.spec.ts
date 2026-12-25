import { describe, expect, it } from 'bun:test';
import { run, worktree } from '../../test/support/reduce.js';
import type { Input, State, WorktreeInfo } from '../shared/protocol.js';
import { TASK_LIMITS, type TaskInfo } from '../shared/tasks.js';
import { parseSetupCommand } from '../crew/commands.js';
import type { Effect } from './reducer.js';
import { HAND_NOTE, REPORT_RETRY_MS, readAddedTaskRef } from './tasks.js';

const STORE = 'store-front/main';
const REMOTE = 'vm1:checkout-api/main';

const task = (patch: Partial<TaskInfo> & Pick<TaskInfo, 'n'>): TaskInfo => ({
	id: `id${patch.n}`,
	title: `Task ${patch.n}`,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-10-02T09:30:00Z',
	updated: '2026-10-02T09:30:00Z',
	...patch,
});

const workstream = (ref: string, tasks: TaskInfo[] = []): WorktreeInfo => ({
	...worktree(ref),
	root: `/crew/workspaces/${ref.replace(/^vm1:/, '')}`,
	...(tasks.length ? { tasks } : {}),
});

const listed = (store: TaskInfo[] = [], remote: TaskInfo[] = []): Input => ({
	type: 'worktrees',
	worktrees: [workstream(STORE, store), workstream(REMOTE, remote)],
});

const base = (store: TaskInfo[] = [], remote: TaskInfo[] = []): State =>
	run([
		{ type: 'machines', machines: [{ id: 'vm1', host: 'dev@vm1', name: 'Build box' }] },
		listed(store, remote),
	]).state;

const crewTasks = (effects: Effect[]) =>
	effects.flatMap((effect) => (effect.type === 'crew_task' ? [effect] : []));

describe('a worktrees list with tasks', () => {
	it("→ state.tasks by workstream, a session per open task in its workstream's folder, none in the list", () => {
		const state = base([
			task({ n: 3, title: 'Fix the cart' }),
			task({ n: 1, closed: '2026-10-02T10:00:00Z' }),
		]);

		expect(state.tasks[STORE]?.map((listedTask) => listedTask.n)).toEqual([3, 1]);
		expect(state.sessions[`${STORE}#3`]).toMatchObject({
			label: '#3 Fix the cart',
			cwd: `/crew/workspaces/${STORE}`,
			status: 'stopped',
		});
		expect(state.sessions[`${STORE}#1`]).toBeUndefined();
		expect(state.order).toEqual([STORE, REMOTE]);
		expect('tasks' in (state.sessions[STORE] ?? {})).toBe(false);
	});

	it('a task gone from the list while its session runs → kept until it stops', () => {
		const started = run([{ type: 'session_started', ref: `${STORE}#3` }], {
			start: base([task({ n: 3 })]),
		}).state;
		const gone = run([listed()], { start: started }).state;

		expect(gone.sessions[`${STORE}#3`]).toBeDefined();
		expect(gone.tasks[STORE]).toBeUndefined();
	});
});

describe('page actions', () => {
	it('task_add → crew task add on the workstream’s machine, refs as that machine knows them', () => {
		const { effects } = run(
			[{ type: 'task_add', workstream: REMOTE, title: ' Check the logs ', body: 'Since Monday' }],
			{
				start: base(),
			},
		);

		expect(crewTasks(effects)).toEqual([
			expect.objectContaining({
				ref: REMOTE,
				command: {
					type: 'task_add',
					ref: 'checkout-api/main',
					title: 'Check the logs',
					body: 'Since Monday',
				},
			}),
		]);
	});

	it('task_add with the main session’s context → crew task add --fork-main', () => {
		const { effects } = run(
			[{ type: 'task_add', workstream: STORE, title: 'Split the cart', forkMain: true }],
			{ start: base() },
		);

		expect(crewTasks(effects)).toEqual([
			expect.objectContaining({
				command: { type: 'task_add', ref: STORE, title: 'Split the cart', fork_main: true },
			}),
		]);
	});

	it('task_start of a fresh task → its session starts on the task itself', () => {
		const { state, effects } = run([{ type: 'task_start', ref: `${STORE}#3` }], {
			start: base([task({ n: 3, title: 'Fix the cart', body: 'It ignores discounts.' })]),
		});

		expect(effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: `${STORE}#3` }),
		);
		expect(state.sessions[`${STORE}#3`]?.queue[0]?.text).toBe(
			'Task #3: Fix the cart\n\nIt ignores discounts.',
		);
	});

	it('task_start of one that ran before → started, nothing sent for it', () => {
		const { state, effects } = run([{ type: 'task_start', ref: `${STORE}#3` }], {
			start: base([task({ n: 3, rounds: { count: 2 } })]),
		});

		expect(effects).toContainEqual(expect.objectContaining({ type: 'worker_start' }));
		expect(state.sessions[`${STORE}#3`]?.queue).toEqual([]);
	});

	it('a closed task, or one of an unknown workstream → refused, nothing runs', () => {
		const closed = run([{ type: 'task_start', ref: `${STORE}#1` }], {
			start: base([task({ n: 1, closed: '2026-10-02T10:00:00Z' })]),
		});
		const unknown = run([{ type: 'task_start', ref: 'gone/main#1' }], { start: base() });

		expect(closed.effects).toEqual([]);
		expect(closed.state.sessions[STORE]?.stream.at(-1)).toMatchObject({ kind: 'notice' });
		expect(unknown.effects).toEqual([]);
	});

	it('task_stop of a running task → its worker stops; of a stopped one → crew task stop releases a claim left behind', () => {
		const running = run([{ type: 'session_started', ref: `${STORE}#3` }], {
			start: base([task({ n: 3 })]),
		}).state;

		expect(
			run([{ type: 'task_stop', ref: `${STORE}#3` }], { start: running }).effects,
		).toContainEqual({
			type: 'worker_stop',
			ref: `${STORE}#3`,
		});
		expect(
			crewTasks(
				run([{ type: 'task_stop', ref: `${STORE}#3` }], { start: base([task({ n: 3 })]) }).effects,
			),
		).toEqual([expect.objectContaining({ command: { type: 'task_stop', ref: `${STORE}#3` } })]);
	});

	const HANDED = '2026-10-02T10:00:00Z';
	const HAND_TEXT = 'Task store-front/main#3 hands its work over: Fix it\nStatus: Done';
	const handed = (at = HANDED) => task({ n: 3, status: 'done', handed: at, hand_text: HAND_TEXT });
	const loaded = (delivered: Record<string, string> = {}, isFresh = false): Input => ({
		type: 'hands_loaded',
		delivered,
		isFresh,
	});

	it('task_hand → crew task hand, then the listing that shows it handed gives its text to the main session as information, labelled', () => {
		const start = run(
			[{ type: 'activate', ref: STORE }, { type: 'session_started', ref: STORE }, loaded()],
			{ start: base([task({ n: 3 })]) },
		).state;
		const asked = run([{ type: 'task_hand', ref: `${STORE}#3` }], { start });

		expect(crewTasks(asked.effects)[0]).toMatchObject({
			command: { type: 'task_hand', ref: `${STORE}#3` },
			next: { kind: 'hand', to: STORE },
		});

		const done = run(
			[
				{
					type: 'crew_task_done',
					id: 'h1',
					ref: `${STORE}#3`,
					ok: true,
					stdout: `${HAND_TEXT}\n`,
					error: null,
					next: { kind: 'hand', to: STORE },
				},
			],
			{ start: asked.state },
		);

		expect(done.effects).toEqual([{ type: 'refresh_worktrees' }]);

		const relisted = run([listed([handed()])], { start: done.state });

		expect(relisted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', ref: STORE, note: HAND_NOTE }),
		);
		expect(relisted.state.sessions[STORE]?.stream.at(-1)).toMatchObject({
			kind: 'user',
			from: 'task #3',
			text: HAND_TEXT,
		});
		expect(relisted.state.handsDelivered).toEqual({ [`${STORE}#3`]: HANDED });

		// Listed again: never given twice.
		const again = run([listed([handed()])], { start: relisted.state });

		expect(again.state.sessions[STORE]?.queue ?? []).toHaveLength(0);
		expect(again.effects.some((effect) => effect.type === 'worker_send')).toBe(false);
	});

	it('handed from the CLI (crew task hand) → delivered from the listing; handed again later → delivered again', () => {
		const start = run([loaded()], { start: base() }).state;
		const first = run([listed([handed()])], { start });

		expect(first.state.sessions[STORE]?.queue[0]).toMatchObject({
			info: 'task #3',
			text: HAND_TEXT,
		});

		const later = run([listed([handed('2026-10-02T11:00:00Z')])], { start: first.state });

		expect(later.state.sessions[STORE]?.queue).toHaveLength(2);
	});

	it('after a restart → what hands.json says was given is not given again; one handed while the server was down goes', () => {
		const listedNow = base([handed(), task({ n: 4, handed: HANDED, hand_text: 'Task 4' })]);
		const restarted = run([loaded({ [`${STORE}#3`]: HANDED })], { start: listedNow });

		expect(restarted.state.sessions[STORE]?.queue.map((message) => message.info)).toEqual([
			'task #4',
		]);
	});

	it('the first start with no hands.json → everything listed counts as given; nothing is delivered', () => {
		const fresh = run([loaded({}, true)], { start: base([handed()]) });

		expect(fresh.state.sessions[STORE]?.queue ?? []).toHaveLength(0);
		expect(fresh.state.handsDelivered).toEqual({ [`${STORE}#3`]: HANDED });
	});

	it("a task's own hand_over tool (task_handed) → the listing delivers it; nothing starts the main session", () => {
		const start = run([loaded()], { start: base([task({ n: 3 })]) }).state;
		const told = run([{ type: 'task_handed', ref: `${STORE}#3`, text: HAND_TEXT }], { start });

		expect(told.effects).toEqual([{ type: 'refresh_worktrees' }]);

		const { state, effects } = run([listed([handed()])], { start: told.state });

		expect(effects.some((effect) => effect.type === 'worker_start')).toBe(false);
		expect(state.sessions[STORE]?.queue[0]).toMatchObject({ info: 'task #3' });
	});

	it('tool_run where main → its prompt to the main session; where task → a new task started at once; the pick remembered', () => {
		const start = run(
			[{ type: 'tools', tools: [{ id: 't1', name: 'Review PR', prompt: 'Review the open PR.' }] }],
			{
				start: base(),
			},
		).state;
		const onMain = run([{ type: 'tool_run', toolId: 't1', where: 'main', workstream: STORE }], {
			start,
		});
		const asTask = run([{ type: 'tool_run', toolId: 't1', where: 'task', workstream: STORE }], {
			start,
		});

		expect(onMain.state.sessions[STORE]?.queue[0]?.text).toBe('Review the open PR.');
		expect(crewTasks(onMain.effects)).toEqual([
			expect.objectContaining({ ref: '', command: { type: 'tool_set', id: 't1', last: 'main' } }),
		]);
		expect(crewTasks(asTask.effects)[0]).toMatchObject({
			command: { type: 'task_add', ref: STORE, title: 'Review PR', body: 'Review the open PR.' },
			next: { kind: 'start', workstream: STORE },
		});

		const away = run(
			[{ type: 'tool_run', toolId: 't1', where: 'main', workstream: 'vm1:store/main' }],
			{
				start: {
					...start,
					sessions: {
						...start.sessions,
						'vm1:store/main': { ...start.sessions[STORE]!, ref: 'vm1:store/main' },
					},
				},
			},
		);

		// Its machine never connected: kept, nothing sent into the void.
		expect(away.state.sessions['vm1:store/main']?.queue.at(-1)?.text).toBe('Review the open PR.');
		expect(away.effects.some((effect) => effect.type === 'worker_send')).toBe(false);

		const added = run(
			[
				{
					type: 'crew_task_done',
					id: 'x',
					ref: STORE,
					ok: true,
					stdout: `${STORE}#7\tnot_started\tReview PR\n`,
					error: null,
					next: {
						kind: 'start',
						workstream: STORE,
						title: 'Review PR',
						body: 'Review the open PR.',
					},
				},
			],
			{ start: asTask.state },
		);

		expect(added.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: `${STORE}#7` }),
		);
		expect(added.state.sessions[`${STORE}#7`]?.queue[0]?.text).toBe(
			'Task #7: Review PR\n\nReview the open PR.',
		);
	});

	it('a command crew refused → said on the workstream’s main session', () => {
		const { state } = run(
			[
				{
					type: 'crew_task_done',
					id: 'x',
					ref: `${STORE}#3`,
					ok: false,
					stdout: '',
					error: 'the task is closed',
					next: { kind: 'none' },
				},
			],
			{ start: base() },
		);

		expect(state.sessions[STORE]?.stream.at(-1)).toMatchObject({
			kind: 'notice',
			text: 'crew: the task is closed',
		});
	});

	it('crew refused a task’s start → its session stops and says why', () => {
		const start = run([{ type: 'task_start', ref: `${STORE}#3` }], {
			start: base([task({ n: 3 })]),
		}).state;
		const { state } = run(
			[{ type: 'task_start_refused', ref: `${STORE}#3`, reason: 'its budget is spent' }],
			{
				start,
			},
		);

		expect(state.sessions[`${STORE}#3`]).toMatchObject({ status: 'stopped', queue: [] });
		expect(state.sessions[`${STORE}#3`]?.stream.at(-1)).toMatchObject({
			text: 'Not started: its budget is spent',
		});
	});
});

describe('a report owed to another machine', () => {
	const CLOSED = '2026-10-02T11:30:00Z';
	// Closed on vm1, opened from this Mac's store-front/main.
	const owed = task({
		n: 4,
		title: 'Check the logs',
		status: 'done',
		summary: 'no errors',
		facts: [{ label: 'PR', value: '#9' }],
		closed: CLOSED,
		report: { to: `main:${STORE}`, pending: true },
	});
	const delivered = { ...owed, report: { to: `main:${STORE}`, pending: false } };

	const reportEffects = (effects: Effect[]) =>
		crewTasks(effects).filter((effect) => effect.id.startsWith('report:'));

	it('→ the main leaves a done task there, about the closed one as that machine names it', () => {
		const { state, effects } = run([listed([], [owed])], { start: base() });

		expect(reportEffects(effects)).toEqual([
			expect.objectContaining({
				ref: STORE,
				command: {
					type: 'task_add',
					ref: STORE,
					title: `${REMOTE}#4: Check the logs`,
					about: `${REMOTE}#4`,
					about_closed: CLOSED,
					summary: 'no errors',
					facts: [{ label: 'PR', value: '#9' }],
					done: true,
				},
				next: { kind: 'report_left', origin: `${REMOTE}#4`, key: `${REMOTE}#4@${CLOSED}` },
			}),
		]);
		expect(state.reportsInFlight).toHaveLength(1);
	});

	it('once: the next listings send nothing while it travels; left → the origin marked; marked → done', () => {
		const first = run([listed([], [owed])], { start: base() });
		const again = run([listed([], [owed]), listed([], [owed])], { start: first.state });

		expect(reportEffects(again.effects)).toEqual([]);

		const left = run(
			[
				{
					type: 'crew_task_done',
					id: 'report',
					ref: STORE,
					ok: true,
					stdout: `${STORE}#9\tdone\t…\n`,
					error: null,
					next: { kind: 'report_left', origin: `${REMOTE}#4`, key: `${REMOTE}#4@${CLOSED}` },
				},
			],
			{ start: again.state },
		);

		expect(crewTasks(left.effects)).toEqual([
			expect.objectContaining({
				ref: `${REMOTE}#4`,
				command: { type: 'task_set', ref: 'checkout-api/main#4', reported: true },
				next: { kind: 'report_marked', key: `${REMOTE}#4@${CLOSED}` },
			}),
		]);

		const marked = run(
			[
				{
					type: 'crew_task_done',
					id: 'mark',
					ref: `${REMOTE}#4`,
					ok: true,
					stdout: '',
					error: null,
					next: { kind: 'report_marked', key: `${REMOTE}#4@${CLOSED}` },
				},
				listed([], [delivered]),
			],
			{ start: left.state },
		);

		expect(marked.state.reportsInFlight).toEqual([]);
		expect(reportEffects(marked.effects)).toEqual([]);
	});

	it('its machine out of reach → retried only after a while, the same report (crew keeps it one)', () => {
		const first = run([listed([], [owed])], { start: base(), at: 1000 });
		const failed = run(
			[
				{
					type: 'crew_task_done',
					id: 'report',
					ref: STORE,
					ok: false,
					stdout: '',
					error: 'offline',
					next: { kind: 'report_left', origin: `${REMOTE}#4`, key: `${REMOTE}#4@${CLOSED}` },
				},
				listed([], [owed]),
			],
			{ start: first.state, at: 2000 },
		);
		const later = run([listed([], [owed])], {
			start: failed.state,
			at: 1000 + REPORT_RETRY_MS + 1,
		});

		expect(reportEffects(failed.effects)).toEqual([]);
		expect(reportEffects(later.effects)).toHaveLength(1);
		expect(reportEffects(later.effects)[0]?.command).toEqual(
			reportEffects(first.effects)[0]?.command,
		);
	});

	it('a report crew delivers itself (the sender on the same machine), or none owed → nothing', () => {
		const local = { ...owed, report: { to: 'checkout-api/wrk1', pending: true } };

		expect(reportEffects(run([listed([], [local])], { start: base() }).effects)).toEqual([]);
		expect(reportEffects(run([listed([], [delivered])], { start: base() }).effects)).toEqual([]);
	});

	it("a long title → the report's title cut to crew's limit with an ellipsis, so crew takes it", () => {
		const long = { ...owed, title: 't'.repeat(190) };
		const [report] = reportEffects(run([listed([], [long])], { start: base() }).effects);
		const title = report?.command.type === 'task_add' ? report.command.title : '';

		expect(title).toHaveLength(TASK_LIMITS.title);
		expect(title.startsWith(`${REMOTE}#4: ttt`)).toBe(true);
		expect(title.endsWith('…')).toBe(true);
		expect(parseSetupCommand(report?.command).ok).toBe(true);
	});

	it('from one remote to another (vm1 to vm2) → left on vm2, about the closed one as vm1:<ref>#<n>', () => {
		const REMOTE2 = 'vm2:admin/main';
		const toVm2 = { ...owed, report: { to: 'vm2:admin/main', pending: true } };
		const start = run([
			{
				type: 'machines',
				machines: [
					{ id: 'vm1', host: 'dev@vm1', name: 'Build box' },
					{ id: 'vm2', host: 'dev@vm2', name: 'GPU box' },
				],
			},
			{
				type: 'worktrees',
				worktrees: [workstream(STORE), workstream(REMOTE), workstream(REMOTE2)],
			},
		]).state;
		const { effects } = run(
			[
				{
					type: 'worktrees',
					worktrees: [workstream(STORE), workstream(REMOTE, [toVm2]), workstream(REMOTE2)],
				},
			],
			{ start },
		);

		expect(reportEffects(effects)).toEqual([
			expect.objectContaining({
				ref: REMOTE2,
				command: expect.objectContaining({
					type: 'task_add',
					ref: 'admin/main',
					about: `${REMOTE}#4`,
					about_closed: CLOSED,
				}),
			}),
		]);
	});

	it('closed, reported, reopened and closed again → a second report, for the new closing', () => {
		const KEY = `${REMOTE}#4@${CLOSED}`;
		const first = run([listed([], [owed])], { start: base() });
		const done = (id: string, next: Extract<Input, { type: 'crew_task_done' }>['next']): Input => ({
			type: 'crew_task_done',
			id,
			ref: STORE,
			ok: true,
			stdout: `${STORE}#9\tdone\t…\n`,
			error: null,
			next,
		});
		const reported = run(
			[
				done('report', { kind: 'report_left', origin: `${REMOTE}#4`, key: KEY }),
				done('mark', { kind: 'report_marked', key: KEY }),
				listed([], [delivered]),
			],
			{ start: first.state },
		);
		const CLOSED_AGAIN = '2026-10-03T08:00:00Z';
		const again = run([listed([], [{ ...owed, closed: CLOSED_AGAIN }])], {
			start: reported.state,
		});

		expect(reportEffects(reported.effects)).toEqual([]);
		expect(reportEffects(again.effects)).toEqual([
			expect.objectContaining({
				command: expect.objectContaining({ about: `${REMOTE}#4`, about_closed: CLOSED_AGAIN }),
				next: {
					kind: 'report_left',
					origin: `${REMOTE}#4`,
					key: `${REMOTE}#4@${CLOSED_AGAIN}`,
				},
			}),
		]);
	});

	it('from this Mac to a remote → about the closed one as main:<ref>#<n>', () => {
		const fromMain = { ...owed, report: { to: `vm1:checkout-api/main`, pending: true } };
		const { effects } = run([listed([fromMain])], { start: base() });

		expect(reportEffects(effects)[0]).toMatchObject({
			ref: REMOTE,
			command: { ref: 'checkout-api/main', about: `main:${STORE}#4` },
		});
	});
});

describe('readAddedTaskRef', () => {
	it.each([
		[`${STORE}#7\tnot_started\tReview\n`, STORE, `${STORE}#7`],
		['checkout-api/main#2\tnot_started\tx\n', REMOTE, `${REMOTE}#2`],
		['', STORE, null],
		['nonsense', STORE, null],
	])('%j on %s → %s', (stdout, ref, expected) => {
		expect(readAddedTaskRef(stdout, ref)).toBe(expected);
	});
});
