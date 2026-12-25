// A store as the Voice OS tab's tests and screenshots see it, through the chat API only: two
// workstreams here (one with a permission waiting and a working task, one with a plan), one on a
// connected machine with a blocked call and a dead server, one on a machine out of reach, an
// inactive one, a plain session, Chat's groups "work" and "ops", saved tools. Generic example names
// only.
import type { WorktreeInfo } from '../../src/shared/protocol.js';
import type { Input, StreamItem } from '../../src/shared/protocol.js';
import type { TaskInfo } from '../../src/shared/tasks.js';
import type { Store } from '../../src/state/store.js';
import { createWorktree } from './page-server.js';

export const FRONT = 'store-front/main';
export const API = 'store-api/main';
export const SIGNALS = 'vm1:signals/wrk1';
const ADMIN = 'vm2:admin/main';
const CREW = 'crew/main';
export const NOTES = 'chat/notes';
const CHECKOUT_TASK = `${FRONT}#2`;
const EXPORT_TASK = `${API}#1`;

const task = (n: number, title: string, overrides: Partial<TaskInfo> = {}): TaskInfo => ({
	n,
	id: `ab${n}c${n}`,
	title,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-02T09:00:00Z',
	updated: `2026-12-02T10:0${n}:00Z`,
	...overrides,
});

// Ten minutes ago: a running tool's clock reads like a real one.
let at = Date.now() - 10 * 60_000;

const nextAt = (): number => {
	at += 1;

	return at;
};

const line = (kind: 'user' | 'text', text: string, from?: string): StreamItem => {
	const id = nextAt();

	return kind === 'user' && from
		? { id: `s${id}`, at: id, kind, text, from }
		: { id: `s${id}`, at: id, kind, text };
};

const tool = (name: string, summary: string, toolUseId?: string): StreamItem => {
	const id = nextAt();

	return { id: `s${id}`, at: id, kind: 'tool', name, summary, ...(toolUseId ? { toolUseId } : {}) };
};

const FRONT_STREAM: StreamItem[] = [
	line('user', 'add stripe checkout to the cart page, and keep the retry logic from the old flow'),
	line('text', 'Reading the cart page and the old checkout flow first.'),
	tool('Read', 'Read src/cart/CartPage.tsx'),
	tool('Grep', 'Grep retryPayment · 3 files'),
	line(
		'text',
		"The old flow retries card errors up to three times, with backoff. I'll move that into a `useCheckout` hook and put Stripe Elements on the cart page, and I opened a task to write the retry tests beside it.",
	),
	tool('Write', 'Write src/cart/useCheckout.ts'),
	{
		id: 'diff-1',
		at: nextAt(),
		kind: 'diff',
		filePath: 'src/cart/useCheckout.ts',
		lines: [
			'src/cart/useCheckout.ts',
			'+export const useCheckout = (cart: Cart) => {',
			'+  const pay = withRetry(confirmPayment, { tries: 3, backoffMs: 400 });',
			'+  return { pay, status };',
			'+};',
		],
	},
	{
		id: 'aside-1',
		at: nextAt(),
		kind: 'aside',
		question: 'does it log card numbers anywhere?',
		answer: 'No. Only the last four digits reach the logs, through `maskCard`.',
		status: 'answered',
	},
	line('text', 'I need the Stripe client package for the browser side.'),
];

// The line that says it opened the checkout task: the task's card shows right after it.
const OPENED_TASK_LINE = FRONT_STREAM[4] as StreamItem;

const API_STREAM: StreamItem[] = [
	line('user', 'we need to store every payment attempt, plan the migration'),
	tool('Read', 'Read migrations/0041_orders.sql'),
	tool('Read', 'Read src/orders/pay.ts'),
	line('text', "Here's the plan. Nothing changes until you approve it."),
];

const SIGNALS_STREAM: StreamItem[] = [
	line('user', 'why does the ingest job drop events that arrive after midnight UTC?'),
	line(
		'text',
		"The window closes on the event's local date, not UTC, so late events land in a window that is already sealed. I fixed the key; pushing the branch so CI runs on Linux.",
	),
	tool('Edit', 'Edit ingest/window.ts'),
];

const CHECKOUT_STREAM: StreamItem[] = [
	line(
		'user',
		'write tests for the checkout retry: card declines, timeouts, and the three-retry limit',
		FRONT,
	),
	tool('Read', 'Read src/cart/useCheckout.ts'),
	tool('Agent', 'Agent find every retryPayment caller', 'tu-explore'),
	tool('Write', 'Write src/cart/useCheckout.test.ts'),
	tool('Bash', 'Bash pnpm test useCheckout'),
];

const EXPORT_STREAM: StreamItem[] = [
	line('user', 'add a CSV export of orders for a date range, for the finance team'),
	tool('Read', 'Read src/orders/list.ts'),
	line('text', 'Before I write the exporter: a range can span months.'),
];

// What crew lists; added: tasks it made in store-front since.
const listWorktrees = (added: TaskInfo[] = []): WorktreeInfo[] => [
	createWorktree('setup', true),
	{
		...createWorktree(FRONT),
		branch: 'main',
		root: `/w/${FRONT}`,
		tasks: [
			task(2, 'Checkout retry', {
				status: 'working',
				from: FRONT,
				summary: '7 of 12 tests',
				// Opened by the line that says so: its card shows there in the stream.
				created: new Date(OPENED_TASK_LINE.at).toISOString(),
			}),
			...added,
			task(1, 'Old cart banner', {
				status: 'done',
				body: 'Take the banner off the cart page.',
				summary: 'removed, with its styles',
				rounds: { count: 2 },
				closed: '2026-12-03T10:00:00Z',
			}),
		],
	},
	{
		...createWorktree(API),
		branch: 'main',
		root: `/w/${API}`,
		tasks: [
			task(1, 'Order export CSV', {
				status: 'needs_you',
				summary: 'one file per day, or the range?',
			}),
		],
	},
	{
		...createWorktree(CREW),
		branch: 'main',
		tasks: [task(2, 'Review the cart copy', { status: 'working' })],
	},
	{
		...createWorktree(SIGNALS),
		label: 'signals/wrk1',
		branch: 'wrk1/late-events',
		root: '/w/signals/wrk1',
		tasks: [task(3, 'Backfill late events')],
	},
	{ ...createWorktree(ADMIN), label: 'admin/main', branch: 'main' },
	{ ...createWorktree(NOTES), label: 'notes', branch: '', isChat: true },
];

// crew has made a task the page asked for, and lists it.
export const listAddedTask = (store: Store, n: number, title: string): void => {
	store.dispatch({ type: 'worktrees', worktrees: listWorktrees([task(n, title)]) });
};

export const seedVoiceOs = (store: Store): void => {
	const inputs: Input[] = [
		{
			type: 'machines',
			machines: [
				{ id: 'vm1', host: 'dev@studio-mini', name: 'studio-mini' },
				{ id: 'vm2', host: 'dev@build-box', name: 'build-box' },
			],
		},
		{
			type: 'worktrees',
			worktrees: listWorktrees(),
		},
		{ type: 'activate', ref: FRONT },
		{ type: 'session_started', ref: FRONT },
		{ type: 'activate', ref: API },
		{ type: 'session_started', ref: API },
		{ type: 'activate', ref: SIGNALS },
		{ type: 'activate', ref: ADMIN },
		{ type: 'activate', ref: NOTES },
		{ type: 'session_started', ref: NOTES },
		{ type: 'create_group', refs: [FRONT, API], name: 'work', color: 'blue' },
		{ type: 'create_group', refs: [SIGNALS, ADMIN], name: 'ops', color: 'teal' },
		{ type: 'machine_resynced', id: 'vm1', inputs: [{ type: 'session_started', ref: SIGNALS }] },
		{
			type: 'machine_status',
			id: 'vm2',
			status: 'unreachable',
			detail: 'ssh: connect to host build-box: timed out',
		},
		{ type: 'history_restored', ref: FRONT, items: FRONT_STREAM },
		{ type: 'history_restored', ref: API, items: API_STREAM },
		{ type: 'history_restored', ref: SIGNALS, items: SIGNALS_STREAM },
		{ type: 'history_restored', ref: CHECKOUT_TASK, items: CHECKOUT_STREAM },
		{ type: 'history_restored', ref: EXPORT_TASK, items: EXPORT_STREAM },
		{ type: 'session_model', ref: FRONT, model: 'claude-opus-5-5' },
		{ type: 'context_usage', ref: FRONT, used: 76_000, max: 200_000 },
		{ type: 'session_model', ref: API, model: 'claude-opus-5-5' },
		{ type: 'session_model', ref: SIGNALS, model: 'claude-sonnet-5-5' },
		{ type: 'session_model', ref: CHECKOUT_TASK, model: 'claude-sonnet-5-5' },
		{ type: 'context_usage', ref: CHECKOUT_TASK, used: 76_000, max: 200_000 },
		{
			type: 'subagent_started',
			ref: CHECKOUT_TASK,
			taskId: 'sa-1',
			agentType: 'Explore',
			description: 'find every retryPayment caller',
			isBackground: false,
			toolUseId: 'tu-explore',
		},
		{
			type: 'subagent_item',
			ref: CHECKOUT_TASK,
			taskId: 'sa-1',
			item: { kind: 'tool', name: 'Grep', summary: 'Grep retryPayment · 3 files' },
		},
		{
			type: 'subagent_item',
			ref: CHECKOUT_TASK,
			taskId: 'sa-1',
			item: { kind: 'text', text: 'Three callers: CartPage, OrderRetry and the legacy checkout.' },
		},
		{ type: 'subagent_ended', ref: CHECKOUT_TASK, taskId: 'sa-1' },
		{
			type: 'ask_opened',
			ask: {
				id: 'ask-perm',
				ref: FRONT,
				at: at + 10,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run pnpm add @stripe/stripe-js',
				input: { command: 'pnpm add @stripe/stripe-js', description: 'installs the Stripe client' },
				suggestions: [
					{
						type: 'addRules',
						behavior: 'allow',
						destination: 'localSettings',
						rules: [{ toolName: 'Bash', ruleContent: 'pnpm add:*' }],
					},
				],
			},
		},
		{
			type: 'ask_opened',
			ask: {
				id: 'ask-plan',
				ref: API,
				at: at + 20,
				kind: 'plan',
				input: {},
				plan: '## Payment attempts\n\n1. Add `payment_attempts`, indexed on `order_id`\n2. Write one row per attempt in `pay.ts`\n3. Backfill from the payments log, in batches of 1,000\n4. Tests for retries and declines',
			},
		},
		{
			type: 'ask_opened',
			ask: {
				id: 'ask-question',
				ref: EXPORT_TASK,
				at: at + 30,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'One file per day, or one for the whole range?',
						options: [
							{ label: 'One file per day', description: 'easier to re-run one day' },
							{ label: 'One for the whole range', description: 'one download for finance' },
						],
						multiSelect: false,
					},
				],
			},
		},
		{ type: 'turn_started', ref: SIGNALS },
		{ type: 'send', ref: SIGNALS, text: 'also check what happens on the DST switch' },
		{ type: 'session_started', ref: CHECKOUT_TASK },
		{ type: 'turn_started', ref: CHECKOUT_TASK },
		{
			type: 'denied',
			ref: SIGNALS,
			toolName: 'Bash',
			summary: 'run git push --force-with-lease origin wrk1/late-events',
		},
		{
			type: 'dev_servers',
			ref: FRONT,
			servers: [
				{
					name: 'web',
					port: 5173,
					url: 'http://localhost:5173',
					state: 'running',
					detail: 'vite ready in 412 ms',
				},
				{
					name: 'api',
					port: 4000,
					url: 'http://localhost:4000',
					state: 'running',
					detail: 'listening on 0.0.0.0:4000',
				},
			],
			isSettled: true,
		},
		{
			type: 'dev_servers',
			ref: SIGNALS,
			servers: [
				{
					name: 'ingest',
					port: 7071,
					url: 'http://localhost:7071',
					state: 'running',
					detail: 'listening on :7071',
				},
				{
					name: 'worker',
					port: 7070,
					url: null,
					state: 'died',
					detail: 'exit 1 · EADDRINUSE :7070',
				},
			],
			isSettled: true,
		},
		{
			type: 'tools',
			tools: [
				{
					id: 'release-notes',
					name: 'Release notes',
					prompt: 'Write release notes from the commits since the last tag.',
				},
				{
					id: 'seed-demo',
					name: 'Seed demo data',
					prompt: 'Fill the local database with 50 orders.',
				},
				{
					id: 'lighthouse',
					name: 'Lighthouse report',
					prompt: 'Score the cart and checkout pages.',
				},
			],
		},
	];

	for (const input of inputs) {
		store.dispatch(input);
	}
};
