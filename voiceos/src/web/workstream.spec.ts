import { describe, expect, it } from 'bun:test';
import type { PendingAsk, Session, State } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import { createInitialState, createSession } from '../state/reducer.js';
import { describeSessionBadge } from './derive.js';
import {
	describeHomeLead,
	describeMainRow,
	describeNow,
	describeStatusBlock,
	describeTaskCounts,
	describeTaskMeta,
	describeTaskRow,
	listHomeProjects,
	listHomeSections,
	listTaskActions,
	listTasksWaitingOnYou,
	listWorkstreamTasks,
	readParentView,
	readTabParts,
	readToolWhere,
	taskRowActions,
} from './workstream.js';

const NOW = Date.parse('2026-12-01T10:10:00Z');

const task = (n: number, patch: Partial<TaskInfo> = {}): TaskInfo => ({
	n,
	id: `t${n}`,
	title: `Task ${n}`,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T10:00:00Z',
	updated: '2026-12-01T10:00:00Z',
	...patch,
});

const session = (ref: string, patch: Partial<Session> = {}): Session => ({
	...createSession({
		ref,
		label: ref,
		branch: 'b',
		cwd: '/w',
		dirs: [],
		isPinned: ref === 'setup',
	}),
	...patch,
});

const stateOf = (patch: Partial<State> = {}): State => {
	const sessions = [
		session('setup'),
		session('store/checkout', { status: 'idle' }),
		session('store/search'),
		session('store/checkout#2'),
		session('admin/main'),
		session('chat/3fa9c1', { isChat: true, label: 'research' }),
	];

	return {
		...createInitialState(),
		sessions: Object.fromEntries(sessions.map((item) => [item.ref, item])),
		order: ['setup', 'store/checkout', 'admin/main', 'store/search', 'chat/3fa9c1'],
		active: ['store/checkout', 'admin/main'],
		tasks: {
			'store/checkout': [
				task(1, { status: 'done' }),
				task(2, { status: 'working' }),
				task(3, { status: 'needs_you' }),
				task(4, { closed: '2026-12-01T10:05:00Z' }),
			],
		},
		...patch,
	};
};

describe('listWorkstreamTasks', () => {
	it('open ones newest first; closed ones apart', () => {
		const { open, closed } = listWorkstreamTasks(stateOf(), 'store/checkout');

		expect(open.map((each) => each.n)).toEqual([3, 2, 1]);
		expect(closed.map((each) => each.n)).toEqual([4]);
		expect(listWorkstreamTasks(stateOf(), 'admin/main')).toEqual({ open: [], closed: [] });
	});
});

describe("a task's row in the sidebar", () => {
	it.each<[string, Partial<TaskInfo>, string]>([
		['not started', {}, 'Not started'],
		['opened by another workstream', { from: 'admin/main' }, 'Not started · opened by admin/main'],
		[
			'working: how long this run has gone',
			{ status: 'working', run: { id: 'r', owner: 1, started: '2026-12-01T10:06:00Z' } },
			'Working · 4m',
		],
		[
			'waiting: on what',
			{ status: 'waiting', summary: 'for re-review' },
			'Waiting · for re-review',
		],
		[
			'done and handed',
			{ status: 'done', handed: '2026-12-01T10:08:00Z' },
			'Handed over · to the main session',
		],
		[
			'needs you, handed: handed wins',
			{ status: 'needs_you', handed: '2026-12-01T10:08:00Z', summary: 'merge it' },
			'Handed over · to the main session',
		],
		['done', { status: 'done' }, 'Done'],
		[
			'needs you at its budget: the limit, never the spend',
			{ status: 'needs_you', budget: { limit: 5, spent: 5.2 }, summary: 'stopped' },
			'Needs you · spent its $5',
		],
		['needs you: why', { status: 'needs_you', summary: 'Interrupted' }, 'Needs you · Interrupted'],
		['closed', { closed: '2026-12-01T10:05:00Z' }, 'Closed · 5m ago'],
	])('%s → %p', (_name, patch, want) => expect(describeTaskRow(task(1, patch), NOW)).toBe(want));
});

describe('describeTaskMeta', () => {
	it('the status, and how long it has been so', () => {
		expect(describeTaskMeta(task(1), NOW)).toBe('Not started');
		expect(describeTaskMeta(task(1, { status: 'done' }), NOW)).toBe('Done · 10m ago');
		expect(describeTaskMeta(task(1, { closed: '2026-12-01T10:05:00Z' }), NOW)).toBe('Closed');
	});
});

describe('the status block', () => {
	it('a note not started: its status and its own text; nothing about budget or runs', () =>
		expect(
			describeStatusBlock(task(1, { body: 'Find out why.', budget: { limit: 5, spent: 0 } }), NOW),
		).toEqual({
			dot: 'ring',
			label: 'Not started',
			note: 'updated 10m ago',
			sentence: null,
			facts: [],
			body: 'Find out why.',
		}));

	it('a task that ran: its sentence and lines, then its runs; the brief is in its history', () => {
		const block = describeStatusBlock(
			task(1, {
				status: 'working',
				body: 'Find out why.',
				summary: 'Comparing the two.',
				facts: [{ label: 'Next', value: 'Read the fee pages' }],
				rounds: { count: 2 },
				run: { id: 'r', owner: 1, started: '2026-12-01T10:06:00Z' },
			}),
			NOW,
		);

		expect(block.sentence).toBe('Comparing the two.');
		expect(block.body).toBeNull();
		expect(block.facts).toEqual([
			{ label: 'Next', value: 'Read the fee pages' },
			{ label: 'Runs', value: '2 runs · this one started 4m ago' },
		]);
	});

	it('stopped at a limit, handed, from elsewhere → each a line', () =>
		expect(
			describeStatusBlock(
				task(1, {
					status: 'needs_you',
					rounds: { count: 3, limit: 3 },
					handed: '2026-12-01T10:08:00Z',
					from: 'vm1:admin/main',
				}),
				NOW,
			).facts,
		).toEqual([
			{ label: 'Runs', value: '3 runs' },
			{ label: 'Stopped', value: 'It 3 runs, its limit' },
			{ label: 'Handed', value: 'To the main session' },
			{ label: 'From', value: 'vm1:admin/main' },
		]));
});

describe("a task's actions", () => {
	const kinds = (patch: Partial<TaskInfo>, sessionPatch: Partial<Session> = {}) =>
		listTaskActions(task(1, patch), session('store/checkout#1', sessionPatch)).map(
			(action) => `${action.kind}${action.isPrimary ? '*' : ''}`,
		);

	it.each<[string, Partial<TaskInfo>, Partial<Session>, string[]]>([
		['not started → Start leads, Close', {}, {}, ['start*', 'close']],
		['running → only Stop', { status: 'working' }, { status: 'running' }, ['stop']],
		[
			'done → Hand over leads, Continue, Close',
			{ status: 'done' },
			{},
			['hand*', 'start', 'close'],
		],
		['handed → no second hand-over', { status: 'done', handed: 'x' }, {}, ['start', 'close']],
		[
			'waiting, not running → Hand, Continue, Close',
			{ status: 'waiting' },
			{},
			['hand', 'start', 'close'],
		],
		['closed → only Reopen', { closed: '2026-12-01T10:05:00Z' }, {}, ['reopen']],
	])('%s', (_name, patch, sessionPatch, want) => expect(kinds(patch, sessionPatch)).toEqual(want));

	it('a task that ran is continued, never started anew', () =>
		expect(
			listTaskActions(task(1, { status: 'waiting' }), undefined).find(
				(each) => each.kind === 'start',
			)?.label,
		).toBe('Continue'));
});

describe("a task row's hover controls", () => {
	const actions = (patch: Partial<TaskInfo>) =>
		taskRowActions(task(3, patch)).map(
			(each) => `${each.action}:${each.icon}${each.confirm ? '?' : ''}`,
		);

	it.each<[string, Partial<TaskInfo>, string[]]>([
		['not started → Start, Hand, Close', {}, ['start:play', 'hand:hand', 'close:close?']],
		[
			'working → Stop, Hand, Close',
			{ status: 'working' },
			['stop:stop', 'hand:hand', 'close:close?'],
		],
		['waiting → Hand, Close', { status: 'waiting' }, ['hand:hand', 'close:close?']],
		['needs you → Hand, Close', { status: 'needs_you' }, ['hand:hand', 'close:close?']],
		['done → Hand, Close', { status: 'done' }, ['hand:hand', 'close:close?']],
		['handed → no second hand-over', { status: 'done', handed: 'x' }, ['close:close?']],
		['closed → only Reopen', { status: 'done', closed: '2026-12-01T10:05:00Z' }, ['reopen:reopen']],
	])('%s', (_name, patch, want) => expect(actions(patch)).toEqual(want));

	it('Close asks first and says what happens to its branch', () =>
		expect(taskRowActions(task(3)).find((each) => each.action === 'close')?.confirm).toBe(
			"Close #3? Its copy of the repos goes to the trash; its branch is kept if it isn't merged.",
		));
});

describe('readParentView', () => {
	it("a task → its workstream's main session; a workstream → Home as before", () => {
		expect(readParentView(stateOf({ view: { kind: 'session', ref: 'store/checkout#2' } }))).toEqual(
			{
				kind: 'session',
				ref: 'store/checkout',
				from: 'active',
			},
		);
		expect(
			readParentView(stateOf({ view: { kind: 'session', ref: 'store/checkout', from: 'active' } })),
		).toEqual({ kind: 'active' });
	});
});

describe('readToolWhere', () => {
	it('where it ran last; the main session the first time', () => {
		expect(readToolWhere({ last: 'task' })).toBe('task');
		expect(readToolWhere({})).toBe('main');
	});
});

describe('readTabParts', () => {
	it('its own name with its project; a name the developer chose alone; a plain session by its label', () => {
		const state = stateOf({ names: { 'admin/main': 'ops' } });

		expect(readTabParts(state, 'store/checkout')).toEqual({ name: 'checkout', project: 'store' });
		expect(readTabParts(state, 'admin/main')).toEqual({ name: 'ops', project: null });
		expect(readTabParts(state, 'chat/3fa9c1')).toEqual({ name: 'research', project: null });
	});
});

describe("Home's projects", () => {
	it('every workstream under its project in the page order, plain sessions last; never a task or setup', () =>
		expect(
			listHomeProjects(stateOf()).map((project) => [
				project.name,
				project.workstreams.map((row) => `${row.name}${row.isActive ? '' : ' (off)'}`),
			]),
		).toEqual([
			['store', ['checkout', 'search (off)']],
			['admin', ['main']],
			['', ['research (off)']],
		]));

	it('a group the bar draws → its own section first, in the bar order, its members out of their projects', () => {
		const grouped = stateOf({
			active: ['store/checkout', 'admin/main', 'chat/3fa9c1'],
			groups: [{ id: 'g1', name: 'Work', color: 'teal', refs: ['admin/main', 'chat/3fa9c1'] }],
		});
		const { groups, projects } = listHomeSections(grouped);

		expect(
			groups.map(({ group, workstreams }) => [group.name, workstreams.map((row) => row.ref)]),
		).toEqual([['Work', ['admin/main', 'chat/3fa9c1']]]);
		expect(
			projects.map((project) => [project.name, project.workstreams.map((row) => row.name)]),
		).toEqual([['store', ['checkout', 'search']]]);
	});

	it('no groups, or one with a single member here → no group section, every project as before', () => {
		const lone = stateOf({
			groups: [{ id: 'g1', name: 'Work', color: 'teal', refs: ['admin/main', 'vm1:store/main'] }],
		});

		expect(listHomeSections(stateOf())).toEqual({
			groups: [],
			projects: listHomeProjects(stateOf()),
		});
		expect(listHomeSections(lone).groups).toEqual([]);
		expect(listHomeSections(lone).projects).toEqual(listHomeProjects(lone));
	});

	it("a row's counts: what needs you and what is done lead", () => {
		const [store] = listHomeProjects(stateOf());

		expect(store?.workstreams[0]).toMatchObject({ openTasks: 3, doneTasks: 1, needsYou: 1 });
		expect(describeTaskCounts(store!.workstreams[0]!)).toBe('1 needs you · 1 done · 3 tasks');
		expect(describeTaskCounts(store!.workstreams[1]!)).toBe('No tasks');
	});

	it('the lead: how many, in how many projects, and what waits', () => {
		const withSession = stateOf();
		withSession.sessions['store/checkout#3'] = session('store/checkout#3');

		// The plain session is counted apart, as the machine card does: it is no project's workstream.
		expect(describeHomeLead(withSession)).toBe(
			'3 workstreams in 2 projects, and 1 plain session. One thing waits on you.',
		);
		expect(describeHomeLead(stateOf({ order: ['chat/3fa9c1'] }))).toBe('1 plain session.');
		expect(describeHomeLead(stateOf({ order: [] }))).toBe('No workstreams yet.');
	});

	it('what waits on you: done and stuck tasks with a session, newest first', () =>
		expect(
			listTasksWaitingOnYou(
				stateOf({
					tasks: {
						'store/checkout': [
							task(1, { status: 'done', updated: '2026-12-01T10:01:00Z' }),
							task(2, { status: 'needs_you', updated: '2026-12-01T10:02:00Z' }),
						],
					},
					sessions: {
						...stateOf().sessions,
						'store/checkout#1': session('store/checkout#1'),
						'store/checkout#2': session('store/checkout#2'),
					},
				}),
			).map(({ ref }) => ref),
		).toEqual(['store/checkout#2', 'store/checkout#1']));
});

describe("a main session's line", () => {
	const QUESTION: PendingAsk = {
		id: 'q',
		ref: 'store/checkout',
		at: 1,
		kind: 'question',
		input: {},
		questions: [{ question: 'Merge it?', multiSelect: false, options: [] }],
	};

	const row = (state: State, ref: string) => {
		const main = state.sessions[ref]!;

		return describeMainRow(state, main, describeSessionBadge(main, state.asks));
	};

	it('working: on what; asking: that it needs you; stopped: active or not', () => {
		const working = stateOf();
		working.sessions['store/checkout'] = session('store/checkout', {
			status: 'running',
			requests: [{ text: 'QA the stock check with the servers', at: 1 }],
		});

		expect(row(working, 'store/checkout')).toBe('Working · QA the stock check with the servers');
		expect(row(stateOf({ asks: [QUESTION] }), 'store/checkout')).toBe('Needs you · question');
		expect(row(stateOf(), 'store/checkout')).toBe('Idle');
		expect(row(stateOf(), 'store/search')).toBe('Not active');
		expect(row(stateOf(), 'admin/main')).toBe('Ready');
	});

	it("Home's line: what it asks first; not active says so", () => {
		expect(describeNow(stateOf({ asks: [QUESTION] }), 'store/checkout')).toBe('Asks: Merge it?');
		expect(describeNow(stateOf(), 'store/search')).toBe('Not active');
	});
});
