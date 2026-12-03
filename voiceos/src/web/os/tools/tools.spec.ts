import { describe, expect, it } from 'bun:test';
import type { ActionSpec, MutationResult } from '@furlanluka/gen-ui-workspace/protocol';
import type { ApiAsk, ApiWorkstream } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { MACHINES, permission, session, summary, task } from '../spec-fixtures.js';
import { toRunCall } from './dispatch.js';
import { allTasks, findSessions, needsYou, sessionsList } from './list-tools.js';
import {
	answerAsk,
	decideQueued,
	type MUTATIONS,
	sendWords,
	serversLifecycle,
	taskVerb,
} from './mutations.js';
import { TOOL } from './names.js';
import { ROOT, rootOfScreen, rootsFor, TOOLS } from './registry.js';
import { screenOfPane } from './screens.js';
import {
	describeSession,
	sessionActions,
	sessionView,
	taskView,
	toSessionPaneData,
	viewOf,
} from './session-tools.js';
import { devServers, describeServers, runsView, serversActions } from './side-tools.js';

const WORKSTREAM: ApiWorkstream = {
	ref: 'store-front/main',
	machine: null,
	label: 'store-front',
	name: null,
	branch: 'main',
	isChat: false,
	isRepoless: false,
	root: '/w',
	status: 'idle',
	isActive: true,
	openTasks: 1,
	servers: [
		{ name: 'web', port: 4200, url: 'http://localhost:4200', state: 'running', detail: null },
		{ name: 'api', port: 4100, url: null, state: 'died', detail: 'exit 1' },
	],
};

const overview = (overrides: Partial<Overview> = {}): Overview => ({
	sessions: [
		summary('store-front/main', { label: 'store-front' }),
		summary('chat/notes', { label: 'notes' }),
	],
	asks: [],
	denials: [],
	workstreams: [WORKSTREAM],
	tasks: [task(1), task(2, { status: 'needs_you', summary: 'Which cart?' })],
	machines: MACHINES,
	isLoaded: true,
	error: null,
	...overrides,
});

const main = session({
	ref: 'store-front/main',
	label: 'store-front',
	workstream: 'store-front/main',
});

const ids = (actions: (ActionSpec | false | null | undefined)[]): string[] =>
	actions.filter((each): each is ActionSpec => Boolean(each)).map((each) => each.id);

const byId = (actions: (ActionSpec | false | null | undefined)[], id: string): ActionSpec => {
	const found = actions.find(
		(each): each is ActionSpec => Boolean(each) && (each as ActionSpec).id === id,
	);

	if (!found) {
		throw new Error(`no action ${id}`);
	}

	return found;
};

// A chat API client that answers each read from fixtures and records every action.
const fakeApi = (
	reads: Record<string, unknown>,
	answer: ActResult = { ok: true, isQueued: false },
) => {
	const acts: { method: HttpMethod; path: string; body?: unknown }[] = [];
	const api = {
		load: async (key: { kind: string }) => {
			if (!(key.kind in reads)) {
				throw new Error(`unexpected read ${key.kind}`);
			}

			return reads[key.kind];
		},
		act: async (method: HttpMethod, path: string, body?: unknown) => {
			acts.push({ method, path, ...(body === undefined ? {} : { body }) });

			return answer;
		},
	} as unknown as OsClient;

	return { api, acts };
};

const OVERVIEW_READS = {
	sessions: { sessions: overview().sessions },
	asks: { asks: [] },
	denials: { denials: [] },
	workstreams: { workstreams: [WORKSTREAM] },
	tasks: { tasks: overview().tasks },
	machines: { machines: MACHINES },
};

describe('the registry', () => {
	it('every tool name is unique, and the session and task views carry the names news opens', () => {
		const names = TOOLS.map((tool) => tool.name);

		expect(new Set(names).size).toBe(names.length);
		expect(names).toContain(TOOL.session);
		expect(names).toContain(TOOL.task);
	});

	it('the roots → needs, sessions, tasks, a search by name; an address of a session adds one', () => {
		expect(rootsFor(null).map((root) => root.id)).toEqual([
			ROOT.needs,
			ROOT.sessions,
			ROOT.tasks,
			ROOT.find,
		]);
		const withAddress = rootsFor({ kind: 'session', ref: 'store-front/main#2' });
		const address = withAddress.find((root) => root.id === ROOT.address);

		expect(address).toMatchObject({
			tool: TOOL.task,
			args: { ref: 'store-front/main#2' },
		});
		// The session server runs only a root it offers as a chip.
		expect(address).not.toHaveProperty('suggest');
		expect(rootOfScreen({ kind: 'list', list: 'tasks' })).toBe(ROOT.tasks);
		expect(rootOfScreen({ kind: 'session', ref: 'x/main' })).toBe(ROOT.address);
	});

	it('every action of every pane below targets a tool in the registry', () => {
		const names = new Set(TOOLS.map((tool) => tool.name));
		const data = toSessionPaneData(
			{ ...main, asks: [permission], queue: [{ id: 'q1', text: 'go', at: 1 }], status: 'running' },
			overview(),
		);

		for (const each of [
			...sessionActions(data),
			...serversActions(
				{
					label: 'store-front',
					servers: {
						workstream: 'store-front/main',
						isStarting: false,
						servers: WORKSTREAM.servers,
					},
				},
				'store-front/main',
			),
		]) {
			if (each) {
				expect(names.has(each.tool)).toBe(true);
			}
		}
	});
});

describe('the session view', () => {
	it('a main session → its title, its state for voice, never its words', () => {
		const data = toSessionPaneData(
			{
				...main,
				asks: [permission],
				stream: {
					items: [{ id: 'm1', kind: 'assistant', text: 'the secret plan', at: 1 } as never],
					before: null,
				},
			},
			overview(),
		);
		const described = describeSession(data);

		expect(described.title).toBe('store-front');
		expect(described.speech).toBe('store-front waits on permission.');
		expect(described.context).toMatchObject({
			session: 'store-front',
			status: 'idle',
			waitingOn: ['permission'],
		});
		expect(JSON.stringify(described)).not.toContain('the secret plan');
		expect(JSON.stringify(described)).not.toContain('stripe');
	});

	it("a main session → its workstream's cards beside it, a message, no task actions", () => {
		const actions = sessionActions(toSessionPaneData(main, overview()));

		expect(ids(actions)).toEqual([
			'servers',
			'tasks',
			'tools',
			'needs',
			'runs',
			'open_run',
			'open_peer_run',
			'open_task',
			'send',
		]);
		expect(byId(actions, 'servers')).toMatchObject({
			placement: 'beside',
			tool: TOOL.devServers,
			args: { workstream: 'store-front/main' },
		});
		expect(byId(actions, 'send').params).toEqual({
			text: { type: 'text', description: 'The words for the session', verbatim: true },
		});
		expect(byId(actions, 'servers').label).toBe("Show store-front's dev servers");
	});

	it('a permission ask → allow, always and deny, each the answer by its id', () => {
		const actions = sessionActions(toSessionPaneData({ ...main, asks: [permission] }, overview()));

		expect(byId(actions, 'allow')).toMatchObject({
			tool: answerAsk.name,
			args: { askId: 'a1', kind: 'permission', decision: 'allow' },
		});
		expect(byId(actions, 'always').args).toMatchObject({ decision: 'always' });
		expect(byId(actions, 'deny').label).toBe('Deny Bash for store-front');
	});

	it('a question → answer (the open question fixed, never a chip) and decline', () => {
		const question: ApiAsk = {
			id: 'q1',
			ref: 'store-front/main',
			at: 1,
			kind: 'question',
			questions: [
				{
					question: 'Which cart?',
					options: [{ label: 'old' }, { label: 'new' }],
					multiSelect: false,
				},
				{ question: 'Ship?', options: [], multiSelect: false },
			],
			answers: { 'Which cart?': 'new' },
		} as ApiAsk;
		const actions = sessionActions(toSessionPaneData({ ...main, asks: [question] }, overview()));

		expect(byId(actions, 'answer')).toMatchObject({ args: { question: 'Ship?' }, suggest: false });
		expect(ids(actions)).toContain('decline');
	});

	it('a working session, queued words and a blocked call → stop, send now / take back, allow / leave blocked', () => {
		const actions = sessionActions(
			toSessionPaneData(
				{
					...main,
					status: 'running',
					queue: [{ id: 'q1', text: 'next', at: 1 }],
					denials: [{ id: 'd1', ref: main.ref, toolName: 'Bash', summary: 'rm', at: 1 }],
				},
				overview(),
			),
		);

		expect(ids(actions)).toEqual(
			expect.arrayContaining([
				'interrupt',
				'send_now:q1',
				'take_back:q1',
				'allow_denied',
				'dismiss_denied',
			]),
		);
		expect(byId(actions, 'take_back:q1').suggest).toBe(false);
	});

	it('an open task → its parent, start, hand over, and close behind a yes that names it', () => {
		const taskSession = session({
			ref: 'store-front/main#1',
			kind: 'task',
			label: 'store-front#1',
			workstream: 'store-front/main',
		});
		const data = toSessionPaneData(taskSession, overview());
		const actions = sessionActions(data);

		expect(describeSession(data).title).toBe('Task 1');
		expect(byId(actions, 'parent')).toMatchObject({
			tool: TOOL.session,
			args: { ref: 'store-front/main' },
			label: 'Go to store-front',
		});
		expect(byId(actions, 'start_task').args).toMatchObject({ verb: 'start' });
		expect(byId(actions, 'close_task')).toMatchObject({
			confirm: 'Close Task 1? Its copy of the repos goes.',
			destructive: true,
			args: { verb: 'close', parent: 'store-front/main' },
		});
	});

	it('an inactive workstream → activate; a plain session → no dev servers', () => {
		const chat = session({
			ref: 'chat/notes',
			kind: 'chat',
			label: 'notes',
			isActive: false,
			workstream: 'chat/notes',
		});
		const actions = sessionActions(toSessionPaneData(chat, overview()));

		expect(ids(actions)).toContain('activate');
		expect(ids(actions)).not.toContain('servers');
	});

	it('the loader → the session and the shared lists, read fresh', async () => {
		const { api } = fakeApi({ ...OVERVIEW_READS, session: main });
		const data = await sessionView.load({ fields: { ref: 'store-front/main' }, api });

		expect(data.session).toBe(main);
		expect(data.workstream?.ref).toBe('store-front/main');
		expect(data.openTasks).toBe(2);
	});

	it('a ref → the view it opens in', () => {
		expect(viewOf('store-front/main#1')).toBe(taskView);
		expect(viewOf('store-front/main')).toBe(sessionView);
	});
});

describe('the dev servers view', () => {
	const data = {
		label: 'store-front',
		servers: { workstream: 'store-front/main', isStarting: false, servers: WORKSTREAM.servers },
	};

	it('a failing server → said, logs and Fix for it, stop behind a yes; start once they are stopped', () => {
		expect(describeServers(data).speech).toBe('api is failing.');
		const actions = serversActions(data, 'store-front/main');

		expect(ids(actions)).toEqual(['restart', 'stop', 'logs:web', 'logs:api', 'fix:api']);
		expect(byId(actions, 'stop').confirm).toBe("Stop store-front's dev servers?");
		expect(
			ids(
				serversActions({ ...data, servers: { ...data.servers, servers: [] } }, 'store-front/main'),
			),
		).toEqual(['start']);
	});

	it('the loader → the servers and the workstream by its label', async () => {
		const { api } = fakeApi({ sessions: OVERVIEW_READS.sessions, servers: data.servers });

		expect(await devServers.load({ fields: { workstream: 'store-front/main' }, api })).toEqual(
			data,
		);
	});

	it('a run open → back to the list; another session’s exchange → no list to go back to', () => {
		const ctx = { data: { runs: [] }, self: runsView };

		expect(ids(runsView.actions({ ...ctx, fields: { ref: 'a/main', id: 't1' } }))).toEqual([
			'list',
		]);
		expect(
			ids(runsView.actions({ ...ctx, fields: { ref: 'a/main', id: 't1', other: true } })),
		).toEqual([]);
	});
});

describe('the lists', () => {
	it('all tasks → a row per open task opening its task view as a new group, a start for one not started', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await allTasks.load({ fields: {}, api });
		const actions = allTasks.actions({ data, fields: {} });

		expect(byId(actions, 'open:store-front/main#2')).toMatchObject({
			tool: TOOL.task,
			placement: 'new',
		});
		expect(ids(actions)).toContain('start:store-front/main#1');
		expect(allTasks.describe({ data, fields: {} }).speech).toBe('2 open tasks, 1 needs you.');
	});

	it('sessions → the workstreams and plain sessions, each opening its session', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await sessionsList.load({ fields: {}, api });

		expect(byId(sessionsList.actions({ data, fields: {} }), 'open:store-front/main')).toMatchObject(
			{ tool: TOOL.session },
		);
	});

	it("needs you → a failing server opens its workstream's session, a task its own view", async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await needsYou.load({ fields: {}, api });
		const actions = needsYou.actions({ data, fields: {} });

		expect(byId(actions, 'open:server:store-front/main:api')).toMatchObject({
			tool: TOOL.session,
			args: { ref: 'store-front/main' },
			placement: 'new',
		});
		expect(byId(actions, 'open:task:store-front/main#2')).toMatchObject({ tool: TOOL.task });
	});

	it('a name → every session or open task holding it, any case, ref included', () => {
		expect(findSessions(overview(), 'STORE').map((each) => each.ref)).toEqual([
			'store-front/main',
			'store-front/main#1',
			'store-front/main#2',
		]);
		expect(findSessions(overview(), 'notes').map((each) => each.ref)).toEqual(['chat/notes']);
		expect(findSessions(overview(), '  ')).toEqual([]);
	});
});

describe('the mutations', () => {
	const runOf = (
		mutation: (typeof MUTATIONS)[number],
		fields: Record<string, unknown>,
		answer?: ActResult,
	) => {
		const { api, acts } = fakeApi({}, answer);
		const result = (mutation.run as (ctx: unknown) => Promise<MutationResult>)({
			fields: mutation.fields.parse(fields),
			api,
		});

		return { result, acts };
	};

	it('words → the session’s send; queued → said so', async () => {
		const { result, acts } = runOf(
			sendWords,
			{ ref: 'vm1:a/main#2', label: 'A', text: 'hi' },
			{ ok: true, isQueued: true },
		);

		expect(await result).toMatchObject({
			status: 'done',
			speech: 'Queued: it goes to A once it can take it.',
		});
		expect(acts).toEqual([
			{ method: 'POST', path: '/sessions/vm1%3Aa%2Fmain%232/send', body: { text: 'hi' } },
		]);
	});

	it('a permission answer and a question answer → the ask’s answer body', async () => {
		const denied = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'permission',
			decision: 'deny',
			message: ' no ',
		});
		const answered = runOf(answerAsk, {
			askId: 'q1',
			label: 'A',
			kind: 'question',
			question: 'Which?',
			answer: 'new',
		});

		await denied.result;
		await answered.result;
		expect(denied.acts[0]).toEqual({
			method: 'POST',
			path: '/asks/a1/answer',
			body: { kind: 'permission', decision: 'deny', message: 'no' },
		});
		expect(answered.acts[0]?.body).toEqual({ kind: 'question', answers: { 'Which?': 'new' } });
	});

	it('an answer refused (answered on another device) → a conflict that says why', async () => {
		const { result } = runOf(
			answerAsk,
			{ askId: 'a1', label: 'A', kind: 'plan', isApproved: true },
			{
				ok: false,
				status: 409,
				code: 'ASK_NOT_OPEN',
				message: '',
			},
		);

		expect(await result).toEqual({
			status: 'conflict',
			speech: 'That was already answered, on another device or by the session.',
		});
	});

	it('queued words taken back → a DELETE', async () => {
		const { result, acts } = runOf(decideQueued, {
			ref: 'a/main',
			label: 'A',
			queuedId: 'q1',
			verb: 'take-back',
		});

		await result;
		expect(acts[0]).toEqual({ method: 'DELETE', path: '/sessions/a%2Fmain/queue/q1' });
	});

	it('servers started → undone by a stop; a restart → final', async () => {
		const started = await runOf(serversLifecycle, {
			workstream: 'a/main',
			label: 'A',
			verb: 'start',
		}).result;
		const restarted = await runOf(serversLifecycle, {
			workstream: 'a/main',
			label: 'A',
			verb: 'restart',
		}).result;

		expect(started).toMatchObject({
			status: 'done',
			undo: { tool: serversLifecycle.name, args: { verb: 'stop' } },
		});
		expect(restarted).not.toHaveProperty('undo');
	});

	it("a task closed → its workstream's session in its place; handed → said so", async () => {
		const closed = await runOf(taskVerb, {
			ref: 'a/main#1',
			title: 'Fix',
			verb: 'close',
			parent: 'a/main',
		}).result;
		const handed = runOf(taskVerb, { ref: 'a/main#1', title: 'Fix', verb: 'hand' });

		expect(closed).toMatchObject({
			status: 'done',
			open: { tool: TOOL.session, args: { ref: 'a/main' } },
		});
		expect(await handed.result).toMatchObject({ speech: 'Handed Fix over to the main session.' });
		expect(handed.acts[0]?.path).toBe('/tasks/a%2Fmain%231/hand');
	});
});

describe('toRunCall', () => {
	it.each([
		[{ type: 'answer_permission', askId: 'a', decision: 'always' }, { actionId: 'always' }],
		[
			{ type: 'answer_permission', askId: 'a', decision: 'deny', message: 'no' },
			{ actionId: 'deny', args: { message: 'no' } },
		],
		[
			{ type: 'answer_question', askId: 'a', answers: { 'Which?': 'new' } },
			{ actionId: 'answer', args: { question: 'Which?', answer: 'new' } },
		],
		[{ type: 'answer_plan', askId: 'a', isApproved: false }, { actionId: 'reject_plan' }],
		[{ type: 'answer_command', askId: 'a', isApproved: true }, { actionId: 'approve' }],
		[{ type: 'answer_peer', askId: 'a', isApproved: false }, { actionId: 'refuse' }],
		[{ type: 'promote_queued', ref: 'r', queuedId: 'q1' }, { actionId: 'send_now:q1' }],
		[{ type: 'dismiss_denial', denialId: 'd' }, { actionId: 'dismiss_denied' }],
	] as const)('%j → %j', (action, call) => expect(toRunCall(action as never)).toEqual(call));

	it('a mode, a model, a file taken back → not a pane action: the API takes them', () => {
		expect(toRunCall({ type: 'set_mode', ref: 'r', mode: 'plan', by: 'page' } as never)).toBeNull();
		expect(toRunCall({ type: 'attachment_removed', ref: 'r', id: 'f' } as never)).toBeNull();
	});
});

describe('screenOfPane', () => {
	it('a session, a task, the lists → their address; Needs you → none', () => {
		expect(screenOfPane({ tool: TOOL.task, args: { ref: 'a/main#1' } })).toEqual({
			kind: 'session',
			ref: 'a/main#1',
		});
		expect(screenOfPane({ tool: TOOL.allTasks, args: {} })).toEqual({
			kind: 'list',
			list: 'tasks',
		});
		expect(screenOfPane({ tool: TOOL.needsYou, args: {} })).toBeNull();
	});
});
