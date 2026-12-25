// The chat API's shapes as the Voice OS tab's specs build them.
import type {
	ApiAsk,
	ApiMachine,
	ApiSession,
	ApiSessionSummary,
	ApiTask,
} from '../../api/schema.js';

export const summary = (
	ref: string,
	overrides: Partial<ApiSessionSummary> = {},
): ApiSessionSummary => ({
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
	cwd: '/w',
	error: null,
	needsUser: null,
	askCount: 0,
	queuedCount: 0,
	subagents: [],
	afterPlan: 'auto',
	...overrides,
});

export const agent = (
	taskId: string,
	overrides: Partial<ApiSessionSummary['subagents'][number]> = {},
): ApiSessionSummary['subagents'][number] => ({
	taskId,
	agentType: 'Explore',
	description: `Agent ${taskId}`,
	startedAt: 1,
	step: null,
	isBackground: false,
	...overrides,
});

export const task = (n: number, overrides: Partial<ApiTask> = {}): ApiTask => ({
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

export const MACHINES: ApiMachine[] = [
	{ id: 'vm1', name: 'studio-mini', host: 'dev@mini', status: 'unreachable', detail: 'no route' },
];

export const permission: ApiAsk = {
	id: 'a1',
	ref: 'store-front/main',
	at: 5,
	kind: 'permission',
	toolName: 'Bash',
	summary: 'run pnpm add @stripe/stripe-js',
	input: { command: 'pnpm add @stripe/stripe-js' },
	suggestions: [],
};

export const session = (overrides: Partial<ApiSession>): ApiSession => ({
	...summary('a/main'),
	asks: [],
	denials: [],
	queue: [],
	attachments: [],
	commands: [],
	compactingSince: null,
	draft: '',
	models: [],
	tasks: [],
	stream: { items: [], before: null },
	...overrides,
});
