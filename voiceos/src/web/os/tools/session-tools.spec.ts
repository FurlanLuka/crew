import { describe, expect, it } from 'bun:test';
import type { ApiAsk } from '../../../api/schema.js';
import { permission, session, task } from '../spec-fixtures.js';
import { answerAsk, markShown } from './mutations.js';
import { TOOL } from '../../../shared/os-tools.js';
import {
	describeSession,
	sessionActions,
	sessionView,
	taskView,
	toSessionPaneData,
	viewOf,
} from './session-tools.js';
import { taskDetailsActions } from './task-views.js';
import { byId, click, fakeApi, ids, main, OVERVIEW_READS, overview } from './tool-fixtures.js';

describe('Setup while a first project is set up', () => {
	it.each([
		[true, false],
		[false, true],
	])('set up on it: %p → “what needs me” opens another card: %p', (isAlone, isOffered) => {
		const data = toSessionPaneData({ ...main, kind: 'setup', ref: 'setup' }, overview());

		expect(ids(sessionActions({ ...data, isAlone })).includes('needs')).toBe(isOffered);
	});
});

describe('the setup row’s button, by voice', () => {
	const nextOf = (hint: string | null) =>
		byId(
			sessionActions({
				...toSessionPaneData({ ...main, kind: 'setup', ref: 'setup' }, overview()),
				setupNext: { label: 'Open store-front', words: ['open it'], hint },
			}),
			'setup_next',
		);

	it('no hint → its exact words alone; a hint → other words may mean it too', () => {
		expect(nextOf(null)?.exact).toEqual({ words: ['open it'], isOnly: true });
		expect(nextOf('asked to open it')).toMatchObject({
			exact: { words: ['open it'], isOnly: false },
			hint: 'asked to open it',
			said: expect.arrayContaining(['open', 'can you open']),
		});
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
			branch: 'main',
			permissionMode: 'Auto',
		});
		expect(JSON.stringify(described)).not.toContain('the secret plan');
		expect(JSON.stringify(described)).not.toContain('stripe');
	});

	it('what went on lately → the last words said to it and the lines it said aloud, nothing else', () => {
		const items = [
			{ id: 'u1', kind: 'user', text: 'older words', at: 1 },
			{ id: 'u2', kind: 'user', text: 'fix the\n\ncart total', at: 2 },
			{ id: 'u3', kind: 'user', text: 'from a peer', at: 3, from: 'signals' },
			{ id: 'u4', kind: 'user', text: 'an approval', at: 4, isApproval: true },
			...['one', 'two', 'three', 'four', 'five', 'six'].map((spoken, i) => ({
				id: `m${i}`,
				kind: 'text',
				text: `${spoken}\n\nthe long part`,
				spoken,
				at: 5 + i,
			})),
			{ id: 'm9', kind: 'text', text: 'never said aloud', at: 20 },
		];
		const data = toSessionPaneData(
			{ ...main, stream: { items: items as never, before: null } },
			overview(),
		);
		const described = describeSession(data);

		expect(described.observed).toEqual([
			'The developer last said: fix the cart total',
			'It said: two',
			'It said: three',
			'It said: four',
			'It said: five',
			'It said: six',
		]);
		expect(JSON.stringify({ ...described, observed: [] })).not.toContain('cart total');
	});

	it.each([
		['waiting on an answer', { asks: [permission] }],
		['inactive', { isActive: false }],
	])('a session %s → speech is not sent to it, a dictation still opens', (_name, overrides) => {
		const actions = sessionActions(toSessionPaneData({ ...main, ...overrides }, overview()));
		const { text } = byId(actions, 'send').params;

		expect(text).toMatchObject({ dictate: { start: 'dictation' } });
		expect(text).not.toHaveProperty('direct');
	});

	it("a main session → its workstream's cards beside it, a message, add and close its tasks, no task actions", () => {
		const actions = sessionActions(toSessionPaneData(main, overview()));

		expect(ids(actions)).toEqual([
			'servers',
			// Never api's: it is down and has no address
			'open_page:web',
			'tasks',
			'new_task',
			'close_tasks',
			'close_now:store-front/main#1',
			'close_now:store-front/main#2',
			'closed_tasks',
			'changelog',
			'tools',
			'needs',
			'details',
			'rename',
			'color',
			'deactivate',
			'runs',
			'open_run',
			'open_peer_run',
			'open_session',
			'open_task',
			'send',
		]);
		expect(byId(actions, 'servers')).toMatchObject({
			placement: 'beside',
			tool: TOOL.devServers,
			args: { workstream: 'store-front/main' },
		});
		expect(byId(actions, 'send').params).toEqual({
			text: {
				type: 'text',
				description: 'The message',
				verbatim: true,
				dictate: { start: 'dictation', send: 'send', cancel: 'cancel' },
				direct: true,
			},
		});
		expect(byId(actions, 'send')).toMatchObject({
			label: 'Send a message',
			hint: expect.stringContaining('talking to this session'),
		});
		expect(byId(actions, 'servers').label).toBe('Show the dev servers');
		expect(byId(actions, 'tasks').label).toBe('Show the tasks');
	});

	it('no server with a page up → asking for the page opens the dev servers, never a message', () => {
		const data = toSessionPaneData(main, overview());
		const servers = data.workstream!.servers.map((server) => ({ ...server, url: null }));
		const actions = sessionActions({ ...data, workstream: { ...data.workstream!, servers } });

		expect(ids(actions).filter((id) => id.startsWith('open_page'))).toEqual([]);
		expect(byId(actions, 'no_page')).toMatchObject({
			tool: TOOL.devServers,
			placement: 'beside',
			args: { workstream: 'store-front/main' },
		});
	});

	it('every label is what people say, with no session name in it; a card names its ways in its hint', () => {
		const busy = { ...main, status: 'running' as const, asks: [permission] };
		const actions = sessionActions(toSessionPaneData(busy, overview())).filter(
			(each): each is Exclude<typeof each, false | null | undefined> => Boolean(each),
		);

		expect(actions.filter((each) => /store-front/.test(each.label))).toEqual([]);
		expect(byId(actions, 'interrupt').label).toBe('Stop the session');
		expect(byId(actions, 'interrupt').hint).toContain('“stop it”');
		expect(byId(actions, 'tools').hint).toContain('“open tools”');
		expect(byId(actions, 'tasks').hint).toContain('“what are the tasks”');
		expect(byId(actions, 'servers').hint).toContain('“dev servers”');
	});

	it('a permission ask → allow, always and deny, each the answer by its id', () => {
		const actions = sessionActions(toSessionPaneData({ ...main, asks: [permission] }, overview()));

		expect(byId(actions, 'allow')).toMatchObject({
			tool: answerAsk.name,
			args: { askId: 'a1', kind: 'permission', decision: 'allow' },
		});
		expect(byId(actions, 'always').args).toMatchObject({ decision: 'always' });
		expect(byId(actions, 'allow').label).toBe('Allow the command');
		expect(byId(actions, 'deny').label).toBe('Deny the command');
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
			label: 'Go to the main session',
		});
		expect(byId(actions, 'start_task').args).toMatchObject({ verb: 'start' });
		expect(
			actions.flatMap((each) => (each && /Task 1|store-front/.test(each.label) ? [each.id] : [])),
		).toEqual([]);
		expect(byId(actions, 'close_task')).toMatchObject({
			confirm: 'Close task #1 Task 1? Its copy goes to the trash; its branch is kept if unmerged.',
			destructive: true,
			args: { verb: 'close', parent: 'store-front/main' },
		});
	});

	it('its Claude stopped by itself → restart, the way that kind starts; out of reach or idle → none', async () => {
		const crashed = { status: 'stopped', error: 'exit code 1' } as const;
		const data = toSessionPaneData({ ...main, ...crashed }, overview());
		const inTask = session({
			ref: 'store-front/main#1',
			kind: 'task',
			isActive: false,
			workstream: 'store-front/main',
			...crashed,
		});
		const restartPath = async (pane: ReturnType<typeof toSessionPaneData>) =>
			(await click(byId(sessionActions(pane), 'restart'))).acts.map((each) => each.path);

		expect(data).toMatchObject({ crash: 'exit code 1', tone: 'needs' });
		expect(await restartPath(data)).toEqual(['/sessions/store-front%2Fmain/activate']);
		expect(await restartPath(toSessionPaneData(inTask, overview()))).toEqual([
			'/tasks/store-front%2Fmain%231/start',
		]);
		expect(toSessionPaneData({ ...main, ...crashed, machine: 'vm1' }, overview()).crash).toBeNull();
		expect(ids(sessionActions(toSessionPaneData(main, overview())))).not.toContain('restart');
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
		expect(data.openTasks.map((each) => each.n)).toEqual([1, 2]);
	});

	it('a ref → the view it opens in', () => {
		expect(viewOf('store-front/main#1')).toBe(taskView);
		expect(viewOf('store-front/main')).toBe(sessionView);
	});
});

describe('the session pane’s actions, run', () => {
	const withAsk = (ask: ApiAsk) =>
		sessionActions(toSessionPaneData({ ...main, asks: [ask] }, overview()));

	it('Allow on a permission → that ask answered once; a click on another ask → refused, nothing sent', async () => {
		const allow = byId(withAsk(permission), 'allow');
		const sent = await click(allow, { given: { shown: markShown(permission.id) } });
		const stale = await click(allow, { given: { shown: markShown('an-older-ask') } });

		expect(sent.acts).toEqual([
			{
				method: 'POST',
				path: `/asks/${permission.id}/answer`,
				body: { kind: 'permission', decision: 'allow' },
			},
		]);
		expect(stale.result.status).toBe('conflict');
		expect(stale.acts).toEqual([]);
	});

	it('Deny said alone → no reason sent; said with one → only the person’s words, never a model’s', async () => {
		const deny = byId(withAsk(permission), 'deny');
		const plain = await click(deny, { given: { message: 'Deny.' } });
		const withReason = await click(deny, { given: { message: 'use pnpm instead' } });

		expect(deny.params?.message).toMatchObject({ type: 'text', verbatim: true });
		expect(plain.acts[0]?.body).toEqual({ kind: 'permission', decision: 'deny' });
		expect(withReason.acts[0]?.body).toEqual({
			kind: 'permission',
			decision: 'deny',
			message: 'use pnpm instead',
		});
	});

	it('no answer asks again: the sheet is the confirmation', () => {
		const command = {
			id: 'co',
			ref: main.ref,
			at: 1,
			kind: 'command',
			command: 'clear',
			text: '/clear',
		} as unknown as ApiAsk;

		for (const id of ['always', 'allow', 'deny']) {
			expect(byId(withAsk(permission), id).confirm).toBeUndefined();
		}

		expect(byId(withAsk(command), 'approve').confirm).toBeUndefined();
		expect(byId(withAsk(command), 'refuse').confirm).toBeUndefined();
	});

	it('handing a task over asks for a yes first', () => {
		const taskData = toSessionPaneData(
			session({ ref: 'store-front/main#2', kind: 'task', workstream: 'store-front/main' }),
			overview(),
		);

		expect(byId(sessionActions(taskData), 'hand_task').confirm).toBeTruthy();
	});

	it('Send now and Take back on queued words → their routes', async () => {
		const actions = sessionActions(
			toSessionPaneData({ ...main, queue: [{ id: 'q1', text: 'next', at: 1 }] }, overview()),
		);

		expect((await click(byId(actions, 'send_now:q1'))).acts[0]?.path).toBe(
			'/sessions/store-front%2Fmain/queue/q1/send-now',
		);
		expect((await click(byId(actions, 'take_back:q1'))).acts[0]?.method).toBe('DELETE');
	});

	it('words to the session → sent as said', async () => {
		const send = byId(sessionActions(toSessionPaneData(main, overview())), 'send');

		expect((await click(send, { given: { text: 'run the tests' } })).acts[0]).toEqual({
			method: 'POST',
			path: '/sessions/store-front%2Fmain/send',
			body: { text: 'run the tests' },
		});
	});

	it('a two-question ask whose first was answered elsewhere → a click still showing the first is refused', async () => {
		const ask = {
			id: 'qq',
			ref: main.ref,
			at: 1,
			kind: 'question',
			questions: [
				{ question: 'Which cart?', options: [{ label: 'new' }], multiSelect: false },
				{ question: 'Ship today?', options: [{ label: 'yes' }], multiSelect: false },
			],
			answers: { 'Which cart?': 'new' },
		} as unknown as ApiAsk;
		const answer = byId(withAsk(ask), 'answer');
		const reads = { asks: { asks: [ask] } };
		const stale = await click(answer, {
			reads,
			given: { shown: markShown('qq'), shownQuestion: markShown('Which cart?'), answer: 'old' },
		});
		const fresh = await click(answer, {
			reads,
			given: { shown: markShown('qq'), shownQuestion: markShown('Ship today?'), answer: 'yes' },
		});

		expect(stale.result.status).toBe('conflict');
		expect(stale.acts).toEqual([]);
		expect(fresh.acts[0]?.body).toEqual({ kind: 'question', answers: { 'Ship today?': 'yes' } });
	});
});

describe("a task's session beside its details", () => {
	it.each([
		['start', 'start_task', { status: 'not_started' }],
		['hand', 'hand_task', { status: 'done' }],
	] as const)(
		'%s, offered by both → one thing to the voice, never a "did you mean"',
		(own, there, over) => {
			const row = task(3, over);
			const onSession = sessionActions(
				toSessionPaneData({ ...main, ref: row.ref, kind: 'task' }, overview({ tasks: [row] })),
			);
			const group = byId(onSession, there).group;

			expect(group).toBeDefined();
			expect(byId(taskDetailsActions({ task: row }), own).group).toBe(group);
		},
	);
});
