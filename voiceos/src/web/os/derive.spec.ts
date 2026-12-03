import { describe, expect, it } from 'bun:test';
import type {
	ApiAsk,
	ApiMachine,
	ApiSession,
	ApiSessionSummary,
	ApiTask,
	ApiWorkstream,
} from '../../api/schema.js';
import {
	askTitle,
	describeSessionSub,
	groupSessions,
	groupTasks,
	listNeeds,
	lookOfSession,
	miniLines,
	pickStart,
	readApiWorking,
	screenTitle,
} from './derive.js';

const summary = (ref: string, overrides: Partial<ApiSessionSummary> = {}): ApiSessionSummary => ({
	ref,
	machine: ref.includes(':') ? (ref.split(':')[0] ?? null) : null,
	kind: ref.includes('#') ? 'task' : ref.startsWith('chat/') ? 'chat' : 'main',
	workstream: ref.split('#')[0] ?? ref,
	label: ref,
	name: null,
	branch: 'main',
	status: 'idle',
	isActive: true,
	model: null,
	mode: 'auto',
	context: null,
	costUsd: 0,
	error: null,
	needsUser: null,
	askCount: 0,
	queuedCount: 0,
	...overrides,
});

const task = (n: number, overrides: Partial<ApiTask> = {}): ApiTask => ({
	ref: `store-front/main#${n}`,
	workstream: 'store-front/main',
	machine: null,
	n,
	id: `id${n}`,
	title: `Task ${n}`,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	isClosed: false,
	isHanded: false,
	isRunning: false,
	created: '2026-12-01T10:00:00Z',
	updated: `2026-12-01T10:0${n}:00Z`,
	...overrides,
});

const MACHINES: ApiMachine[] = [
	{ id: 'vm1', name: 'studio-mini', host: 'dev@mini', status: 'unreachable', detail: 'no route' },
];

const permission: ApiAsk = {
	id: 'a1',
	ref: 'store-front/main',
	at: 5,
	kind: 'permission',
	toolName: 'Bash',
	summary: 'run pnpm add @stripe/stripe-js',
	input: { command: 'pnpm add @stripe/stripe-js' },
	suggestions: [],
};

describe('lookOfSession', () => {
	const look = (
		session: ApiSessionSummary,
		extra: { asks?: ApiAsk[]; denials?: number; isOffline?: boolean } = {},
	) =>
		lookOfSession({
			session,
			asks: extra.asks ?? [],
			denials: extra.denials ?? 0,
			isOffline: extra.isOffline ?? false,
		});

	it('an ask, then a blocked call, then waiting → red, named', () => {
		expect(look(summary('store-front/main'), { asks: [permission] })).toEqual({
			tone: 'needs',
			state: 'Needs you · permission',
		});
		expect(look(summary('store-front/main'), { denials: 1 })).toEqual({
			tone: 'needs',
			state: 'Needs you · blocked call',
		});
	});

	it('offline beats working; inactive and idle are told apart', () => {
		expect(look(summary('vm1:a/main', { status: 'running' }), { isOffline: true })).toEqual({
			tone: 'off',
			state: 'Offline',
		});
		expect(look(summary('a/main', { status: 'running' })).tone).toBe('running');
		expect(look(summary('a/main', { isActive: false, status: 'stopped' })).state).toBe('Inactive');
		expect(look(summary('a/main#1', { isActive: false, status: 'stopped' })).state).toBe('Stopped');
		expect(look(summary('a/main')).tone).toBe('good');
	});
});

describe('describeSessionSub', () => {
	it('a task names its number and workstream; an offline machine says so', () => {
		expect(describeSessionSub(summary('store-front/main#2', { branch: 'task/8f21a0' }), [])).toBe(
			'task #2 of store-front/main · This Mac · branch task/8f21a0',
		);
		expect(describeSessionSub(summary('vm1:signals/wrk1'), MACHINES)).toBe(
			'main session · studio-mini is offline · branch main',
		);
	});
});

describe('askTitle', () => {
	it('each kind in a line', () => {
		expect(askTitle(permission)).toBe('Run pnpm add @stripe/stripe-js?');
		expect(
			askTitle({
				id: 'q',
				ref: 'r',
				at: 1,
				kind: 'question',
				questions: [
					{ question: 'First?', options: [], multiSelect: false },
					{ question: 'Second?', options: [], multiSelect: false },
				],
				answers: { 'First?': 'yes' },
			}),
		).toBe('Second?');
		expect(
			askTitle({
				id: 's',
				ref: 'a/main',
				at: 1,
				kind: 'secret',
				to: 'b/main',
				what: 'STRIPE_KEY',
				fromLabel: 'a/main',
				toLabel: 'b/main',
			}),
		).toBe('Copy STRIPE_KEY to a/main?');
	});
});

describe('listNeeds', () => {
	const workstreams: ApiWorkstream[] = [
		{
			ref: 'vm1:signals/wrk1',
			machine: 'vm1',
			label: 'signals/wrk1',
			name: null,
			branch: 'wrk1',
			isChat: false,
			isRepoless: false,
			root: null,
			status: 'idle',
			isActive: true,
			openTasks: 0,
			servers: [{ name: 'worker', port: 7070, url: null, state: 'died', detail: 'EADDRINUSE' }],
		},
	];

	it('asks, blocked calls, tasks that need you, oldest first, then servers that died', () => {
		const rows = listNeeds({
			asks: [permission, { ...permission, id: 'a0', at: 1, kind: 'plan', plan: '…' } as ApiAsk],
			denials: [
				{ id: 'd1', ref: 'vm1:signals/wrk1', toolName: 'Bash', summary: 'git push', at: 3 },
			],
			sessions: [
				summary('store-front/main'),
				summary('vm1:signals/wrk1', { label: 'signals/wrk1' }),
			],
			workstreams,
			tasks: [
				task(1, { status: 'needs_you', updated: '1970-01-01T00:00:00.004Z' }),
				task(2, { status: 'needs_you', isClosed: true }),
			],
		});

		expect(rows.map((row) => [row.title, row.sub])).toEqual([
			['Approve the plan?', 'store-front/main · plan'],
			['git push was blocked', 'signals/wrk1 · blocked call'],
			['Task 1', 'store-front/main#1 · task'],
			['Run pnpm add @stripe/stripe-js?', 'store-front/main · permission'],
			['worker died · EADDRINUSE', 'signals/wrk1 · dev server'],
		]);
		expect(rows.at(-1)?.side).toEqual({ kind: 'servers' });
	});

	it('a secret goes to the session that holds it; a task with an ask is listed once', () => {
		const rows = listNeeds({
			asks: [
				{
					id: 's',
					ref: 'a/main',
					at: 1,
					kind: 'secret',
					to: 'b/main',
					what: 'KEY',
					fromLabel: 'a/main',
					toLabel: 'b/main',
				},
				{ ...permission, ref: 'store-front/main#1' },
			],
			denials: [],
			sessions: [],
			workstreams: [],
			tasks: [task(1, { status: 'needs_you' })],
		});

		expect(rows.map((row) => row.screen)).toEqual([
			{ kind: 'session', ref: 'b/main' },
			{ kind: 'session', ref: 'store-front/main#1' },
		]);
	});
});

describe('groupTasks', () => {
	it('needs you, working and done, not started — newest first in each', () => {
		const groups = groupTasks([
			task(1),
			task(2, { isRunning: true, status: 'working' }),
			task(3, { status: 'needs_you' }),
			task(4, { status: 'done', isClosed: true }),
		]);

		expect(groups.map((group) => [group.head, group.rows.map((row) => row.id)])).toEqual([
			['needs you', ['store-front/main#3']],
			['working and done', ['store-front/main#4', 'store-front/main#2']],
			['not started', ['store-front/main#1']],
		]);
		expect(groups[2]?.rows[0]?.action).toBe('start');
	});
});

describe('groupSessions', () => {
	it('this Mac first, then each machine; tasks and setup left out; inactive ones offer Activate', () => {
		const groups = groupSessions({
			sessions: [
				summary('store-front/main'),
				summary('crew/main', { isActive: false, status: 'stopped' }),
				summary('store-front/main#1'),
				summary('setup', { kind: 'setup' }),
				summary('vm1:signals/wrk1'),
			],
			machines: MACHINES,
			asks: [],
			denials: [],
		});

		expect(
			groups.map((group) => [
				group.head,
				group.isOffline ?? false,
				group.rows.map((row) => row.action),
			]),
		).toEqual([
			['This Mac', false, ['open', 'activate']],
			['studio-mini', true, ['open']],
		]);
	});
});

describe('pickStart', () => {
	it('what needs you first, else the first active workstream, else Sessions', () => {
		expect(pickStart([], [summary('chat/x'), summary('a/main')])).toEqual({
			kind: 'session',
			ref: 'a/main',
		});
		expect(pickStart([], [])).toEqual({ kind: 'list', list: 'sessions' });
	});
});

describe('screenTitle', () => {
	it('a task by its title, a session by its label, a list by its name', () => {
		expect(
			screenTitle(
				{ kind: 'session', ref: 'store-front/main#2' },
				[],
				[task(2, { title: 'Checkout retry' })],
			),
		).toBe('Checkout retry');
		expect(screenTitle({ kind: 'list', list: 'tasks' }, [], [])).toBe('All tasks');
	});
});

const session = (overrides: Partial<ApiSession>): ApiSession => ({
	...summary('a/main'),
	cwd: '/w',
	asks: [],
	denials: [],
	queue: [],
	attachments: [],
	subagents: [],
	compactingSince: null,
	draft: '',
	models: [],
	tasks: [],
	stream: { items: [], before: null },
	...overrides,
});

describe('readApiWorking', () => {
	it('a running tool on its own line; thinking since the words; an ask waits on you; a draft has its caret', () => {
		const items = [
			{ id: 'u', at: 10, kind: 'user' as const, text: 'go' },
			{ id: 't', at: 12, kind: 'tool' as const, name: 'Read', summary: 'Read a.ts' },
		];

		expect(readApiWorking(session({ status: 'running', stream: { items, before: null } }))).toEqual(
			{ kind: 'tool', itemId: 't', since: 12 },
		);
		expect(
			readApiWorking(
				session({ status: 'running', stream: { items: items.slice(0, 1), before: null } }),
			),
		).toEqual({ kind: 'thinking', since: 10 });
		expect(readApiWorking(session({ status: 'running', draft: 'Here' }))).toBeNull();
		expect(readApiWorking(session({ asks: [permission] }))).toEqual({ kind: 'waiting' });
		expect(readApiWorking(session({}))).toBeNull();
	});
});

describe('miniLines', () => {
	it('the last few said and done lines, never results or diffs', () => {
		const lines = miniLines(
			session({
				stream: {
					items: [
						{ id: '1', at: 1, kind: 'user', text: 'add stripe' },
						{ id: '2', at: 2, kind: 'tool_result', ok: false, summary: 'x' },
						{ id: '3', at: 3, kind: 'tool', name: 'Read', summary: 'Read cart.tsx' },
						{ id: '4', at: 4, kind: 'text', text: 'Reading\nit' },
					],
					before: null,
				},
			}),
		);

		expect(lines).toEqual([
			{ kind: 'user', text: '› add stripe' },
			{ kind: 'tool', text: '▸ Read cart.tsx' },
			{ kind: 'text', text: 'Reading it' },
		]);
	});
});
