import { afterEach, describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { listAllowedOrigins, COOKIE_NAME } from '../gateway/auth.js';
import { startGateway, type Gateway } from '../gateway/server.js';
import type { Phone } from '../gateway/phones.js';
import { routeEffect } from '../remote/mapping.js';
import type { Input } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import type { Effect } from '../state/reducer.js';
import { Store } from '../state/store.js';
import { createFakeCrew } from '../../test/support/fake-crew.js';
import { permissionAsk, worktree } from '../../test/support/reduce.js';
import {
	apiErrorSchema,
	apiEventSchema,
	sessionListSchema,
	sessionSchema,
	taskListSchema,
	workstreamListSchema,
	type ApiEvent,
} from './schema.js';

configureLog({ quiet: true });

const TOKEN = 'a'.repeat(64);
const PHONE_KEY = 'k'.repeat(43);
const PHONE: Phone = { id: 'p1', name: 'Phone', keySha256: 'x', created: '2026-01-01' };
const REF = 'store/main';
const REMOTE = 'vm1:store/main';
const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };

const task = (n: number, overrides: Partial<TaskInfo> = {}): TaskInfo => ({
	n,
	id: `abc12${n}`,
	title: `Task ${n}`,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T10:00:00Z',
	updated: '2026-12-01T10:00:00Z',
	...overrides,
});

let gateway: Gateway | null = null;

afterEach(() => {
	gateway?.stop();
	gateway = null;
});

interface Booted {
	store: Store;
	effects: Effect[];
	base: string;
	origin: string;
	phones: Map<string, Phone>;
	crew: ReturnType<typeof createFakeCrew>;
}

// A main with a local workstream (two tasks, a running api server), a remote one on vm1, one tool.
const boot = (): Booted => {
	const store = new Store();
	const effects: Effect[] = [];
	const phones = new Map([[PHONE_KEY, PHONE]]);
	const crew = createFakeCrew({ remotes: ['vm1'] });

	store.onEffect((effect) => {
		effects.push(effect);
	});

	const inputs: Input[] = [
		{ type: 'machines', machines: [VM1] },
		{
			type: 'worktrees',
			worktrees: [
				{
					...worktree(REF),
					root: `/work/${REF}`,
					tasks: [task(1), task(2, { status: 'done', closed: '2026-12-01T12:00:00Z' })],
				},
				{ ...worktree(REMOTE), label: 'store/main' },
			],
		},
		{ type: 'activate', ref: REF },
		{ type: 'session_started', ref: REF },
		{ type: 'activate', ref: REMOTE },
		{ type: 'machine_resynced', id: 'vm1', inputs: [{ type: 'session_started', ref: REMOTE }] },
		{ type: 'tools', tools: [{ id: 'review', name: 'Review', prompt: 'Review the diff.' }] },
		{
			type: 'dev_servers',
			ref: REF,
			servers: [{ name: 'api', port: 4100, url: null, state: 'died', detail: 'exit 1' }],
			isSettled: true,
		},
	];

	for (const input of inputs) {
		store.dispatch(input);
	}

	effects.length = 0;

	gateway = startGateway({
		store,
		token: TOKEN,
		port: 0,
		index: new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
		listAllowedOrigins: (port) => listAllowedOrigins({ port, proxyHost: null, proxyPort: null }),
		onMessage: () => {},
		onAudio: () => {},
		readHealth: () => ({}),
		runCrew: crew.runCrew,
		findPhone: (key) => phones.get(key) ?? null,
		hasPhone: (id) => [...phones.values()].some((phone) => phone.id === id),
		apiFlushMs: 5,
	});

	const origin = `http://localhost:${gateway.port}`;

	return { store, effects, base: `${origin}/api/v1`, origin, phones, crew };
};

const path = (...parts: string[]): string => parts.map(encodeURIComponent).join('/');

interface CallParams {
	booted: Booted;
	route: string;
	method?: string;
	body?: unknown;
	auth?: 'cookie' | 'bearer' | 'phone-cookie' | 'phone-bearer' | 'none';
	origin?: string;
}

const call = ({ booted, route, method = 'GET', body, auth = 'cookie', origin }: CallParams) => {
	const headers: Record<string, string> = { origin: origin ?? booted.origin };

	if (auth === 'cookie' || auth === 'phone-cookie') {
		headers.cookie = `${COOKIE_NAME}=${auth === 'cookie' ? TOKEN : PHONE_KEY}`;
	}

	if (auth === 'bearer' || auth === 'phone-bearer') {
		headers.authorization = `Bearer ${auth === 'bearer' ? TOKEN : PHONE_KEY}`;
	}

	if (body !== undefined) {
		headers['content-type'] = 'application/json';
	}

	return fetch(`${booted.base}/${route}`, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
};

const errorOf = async (response: Response) => apiErrorSchema.parse(await response.json()).error;

describe('auth', () => {
	it('no cookie, no bearer → 401 UNAUTHORIZED', async () => {
		const booted = boot();
		const response = await call({ booted, route: 'sessions', auth: 'none' });

		expect(response.status).toBe(401);
		expect((await errorOf(response)).code).toBe('UNAUTHORIZED');
	});

	it('the page cookie, the token as bearer, a phone key either way → the list', async () => {
		const booted = boot();

		for (const auth of ['cookie', 'bearer', 'phone-cookie', 'phone-bearer'] as const) {
			const response = await call({ booted, route: 'sessions', auth });

			expect(response.status).toBe(200);
		}
	});

	it('a removed phone → 401 on its next request', async () => {
		const booted = boot();

		booted.phones.clear();

		const response = await call({ booted, route: 'sessions', auth: 'phone-bearer' });

		expect(response.status).toBe(401);
	});

	it('a cookie write from another origin → 403, nothing dispatched', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `sessions/${path(REF)}/interrupt`,
			method: 'POST',
			origin: 'http://evil.example',
		});

		expect(response.status).toBe(403);
		expect((await errorOf(response)).code).toBe('ORIGIN_NOT_ALLOWED');
		expect(booted.effects).toEqual([]);
	});

	it('a bearer write needs no origin', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `sessions/${path(REF)}/send`,
			method: 'POST',
			body: { text: 'run the tests' },
			auth: 'bearer',
			origin: 'http://elsewhere.example',
		});

		expect(response.status).toBe(202);
	});
});

describe('reads', () => {
	it('sessions → every machine, kinds and workstreams', async () => {
		const booted = boot();
		const { sessions } = sessionListSchema.parse(
			await (await call({ booted, route: 'sessions' })).json(),
		);
		const byRef = Object.fromEntries(sessions.map((session) => [session.ref, session]));

		expect(byRef[REF]).toMatchObject({
			kind: 'main',
			machine: null,
			isActive: true,
			status: 'idle',
		});
		expect(byRef[REMOTE]).toMatchObject({ kind: 'main', machine: 'vm1' });
		expect(byRef[`${REF}#1`]).toMatchObject({ kind: 'task', workstream: REF });
	});

	it('one session → its asks, servers-free shape and its tasks', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });

		const session = sessionSchema.parse(
			await (await call({ booted, route: `sessions/${path(REF)}` })).json(),
		);

		expect(session.asks.map((ask) => ask.id)).toEqual(['ask-1']);
		expect(session.tasks.map((listed) => listed.ref)).toEqual([`${REF}#1`, `${REF}#2`]);
		expect(session).not.toHaveProperty('spokenInTurn');
	});

	it('an unknown session → 404 SESSION_NOT_FOUND', async () => {
		const booted = boot();
		const response = await call({ booted, route: `sessions/${path('nope/main')}` });

		expect(response.status).toBe(404);
		expect((await errorOf(response)).code).toBe('SESSION_NOT_FOUND');
	});

	it('tasks → filtered by status and workstream', async () => {
		const booted = boot();
		const read = async (query: string) =>
			taskListSchema
				.parse(await (await call({ booted, route: `tasks${query}` })).json())
				.tasks.map((listed) => listed.ref);

		expect(await read('')).toEqual([`${REF}#1`, `${REF}#2`]);
		expect(await read('?status=open')).toEqual([`${REF}#1`]);
		expect(await read('?status=done')).toEqual([`${REF}#2`]);
		expect(await read(`?workstream=${encodeURIComponent(REMOTE)}`)).toEqual([]);
	});

	it('workstreams → with their servers', async () => {
		const booted = boot();
		const { workstreams } = workstreamListSchema.parse(
			await (await call({ booted, route: 'workstreams' })).json(),
		);

		expect(workstreams.map((listed) => listed.ref)).toEqual([REF, REMOTE]);
		expect(workstreams[0]).toMatchObject({
			openTasks: 1,
			servers: [{ name: 'api', state: 'died' }],
		});
	});

	it("a remote workstream's dev logs → crew on that machine", async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `workstreams/${path(REMOTE)}/servers/api/logs?lines=20`,
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ workstream: REMOTE, server: 'api' });
		expect(booted.crew.calls.at(-1)).toEqual({
			machine: 'vm1',
			command: { type: 'dev_logs', ref: 'store/main', server: 'api', lines: 20 },
		});
	});
});

describe('actions', () => {
	it('send → the session gets the words, as from the page', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `sessions/${path(REF)}/send`,
			method: 'POST',
			body: { text: 'run the tests' },
		});

		expect(response.status).toBe(202);
		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', ref: REF, text: 'run the tests' }),
		);
	});

	it('send to a remote session → its effect routed to that machine', async () => {
		const booted = boot();

		await call({
			booted,
			route: `sessions/${path(REMOTE)}/send`,
			method: 'POST',
			body: { text: 'deploy it' },
		});

		const sent = booted.effects.find((effect) => effect.type === 'worker_send');

		expect(sent && routeEffect(sent)).toMatchObject({
			kind: 'remote',
			machine: 'vm1',
			effect: { type: 'worker_send', ref: 'store/main', text: 'deploy it' },
		});
	});

	it('an answer → resolves its ask; the same answer again → 409 ASK_NOT_OPEN', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });

		const answer = () =>
			call({
				booted,
				route: `asks/${path('ask-1')}/answer`,
				method: 'POST',
				body: { kind: 'permission', decision: 'allow' },
			});
		const first = await answer();

		expect(first.status).toBe(202);
		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'resolve_ask', askId: 'ask-1' }),
		);

		const second = await answer();

		expect(second.status).toBe(409);
		expect((await errorOf(second)).code).toBe('ASK_NOT_OPEN');
	});

	it('an answer of the wrong kind → 409 ASK_KIND_MISMATCH, the ask still open', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });

		const response = await call({
			booted,
			route: 'asks/ask-1/answer',
			method: 'POST',
			body: { kind: 'plan', isApproved: true },
		});

		expect(response.status).toBe(409);
		expect((await errorOf(response)).code).toBe('ASK_KIND_MISMATCH');
		expect(booted.store.state.asks.map((ask) => ask.id)).toEqual(['ask-1']);
	});

	it('a bad body → 400 INVALID_BODY', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `sessions/${path(REF)}/mode`,
			method: 'POST',
			body: { mode: 'bypassPermissions' },
		});

		expect(response.status).toBe(400);
		expect((await errorOf(response)).code).toBe('INVALID_BODY');
	});

	it('rename to a name another session has → 409 NAME_TAKEN', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'rename_session', ref: REMOTE, name: 'Builder' });

		const response = await call({
			booted,
			route: `sessions/${path(REF)}/name`,
			method: 'POST',
			body: { name: 'builder' },
		});

		expect(response.status).toBe(409);
		expect((await errorOf(response)).code).toBe('NAME_TAKEN');
	});

	it('create a task → crew task add on its workstream', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: 'tasks',
			method: 'POST',
			body: { workstream: REF, title: 'Fix the flaky test' },
		});

		expect(response.status).toBe(202);
		expect(booted.effects).toContainEqual(
			expect.objectContaining({
				type: 'crew_task',
				command: expect.objectContaining({ type: 'task_add', title: 'Fix the flaky test' }),
			}),
		);
	});

	it('hand over a closed task → 409 TASK_CLOSED', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `tasks/${path(`${REF}#2`)}/hand`,
			method: 'POST',
		});

		expect(response.status).toBe(409);
		expect((await errorOf(response)).code).toBe('TASK_CLOSED');
	});

	it('run a tool → always as a task', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: 'tools/review/run',
			method: 'POST',
			body: { workstream: REF },
		});

		expect(response.status).toBe(202);
		expect(booted.effects).toContainEqual(
			expect.objectContaining({
				type: 'crew_task',
				command: expect.objectContaining({ type: 'task_add' }),
			}),
		);
	});

	it("fix a dev server → crew's fix prompt for the workstream", async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `workstreams/${path(REF)}/servers/api/fix`,
			method: 'POST',
		});

		expect(response.status).toBe(202);
		expect(booted.effects).toContainEqual({ type: 'fix_dev', ref: REF, servers: ['api'] });
	});

	it('fix a server that is not listed → 404 SERVER_NOT_FOUND', async () => {
		const booted = boot();
		const response = await call({
			booted,
			route: `workstreams/${path(REF)}/servers/web/fix`,
			method: 'POST',
		});

		expect(response.status).toBe(404);
		expect((await errorOf(response)).code).toBe('SERVER_NOT_FOUND');
	});
});

const readEvents = async (response: Response, until: (events: ApiEvent[]) => boolean) => {
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	const events: ApiEvent[] = [];
	let buffer = '';

	while (!until(events)) {
		const { value, done } = await reader.read();

		if (done) {
			break;
		}

		buffer += decoder.decode(value);

		const blocks = buffer.split('\n\n');

		buffer = blocks.pop() ?? '';

		for (const block of blocks) {
			const data = block.split('\n').find((line) => line.startsWith('data: '));

			if (data) {
				events.push(apiEventSchema.parse(JSON.parse(data.slice('data: '.length))));
			}
		}
	}

	await reader.cancel();

	return events;
};

describe('events', () => {
	it('hello, then an ask opened and answered, each with its ids', async () => {
		const booted = boot();
		const response = await call({ booted, route: 'events', auth: 'phone-cookie' });

		expect(response.headers.get('content-type')).toStartWith('text/event-stream');

		const pending = readEvents(response, (events) =>
			events.some((event) => event.type === 'ask_answered'),
		);

		await Bun.sleep(20);
		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await Bun.sleep(20);
		await call({
			booted,
			route: 'asks/ask-1/answer',
			method: 'POST',
			body: { kind: 'permission', decision: 'deny' },
		});

		const events = await pending;

		expect(events[0]).toEqual({ type: 'hello', seq: expect.any(Number) });
		expect(events).toContainEqual({ type: 'ask_opened', askId: 'ask-1', ref: REF });
		expect(events).toContainEqual({ type: 'session_changed', ref: REF });
		expect(events).toContainEqual({ type: 'ask_answered', askId: 'ask-1', ref: REF });
	});
});
