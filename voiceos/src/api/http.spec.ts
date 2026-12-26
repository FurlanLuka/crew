import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import type { RunSetupCommand } from '../crew/api.js';
import type { OsRoutes } from './http.js';
import type { Os } from '../os/os.js';
import type { SessionOwner } from '../os/registry.js';
import { listAllowedOrigins, COOKIE_NAME } from '../gateway/auth.js';
import { startGateway, type Gateway } from '../gateway/server.js';
import type { Phone } from '../gateway/phones.js';
import { routeEffect } from '../remote/mapping.js';
import type { Input, PendingAsk } from '../shared/protocol.js';
import { TASK_LIMITS, type TaskInfo } from '../shared/tasks.js';
import type { Effect } from '../state/reducer.js';
import { createFirstRun, type FirstRun } from '../memory/first-run.js';
import { Store } from '../state/store.js';
import { diffStates } from './events.js';
import { createFakeCrew } from '../../test/support/fake-crew.js';
import { permissionAsk, worktree } from '../../test/support/reduce.js';
import {
	acceptedSchema,
	apiErrorSchema,
	apiEventSchema,
	askListSchema,
	denialListSchema,
	groupListSchema,
	machineListSchema,
	sessionListSchema,
	sessionRunsSchema,
	sessionSchema,
	statusSchema,
	taskListSchema,
	taskSchema,
	toolListSchema,
	workstreamListSchema,
	devServersSchema,
	osConfigSchema,
	type ApiClaudeStatus,
	type ApiErrorCode,
	type ApiEvent,
} from './schema.js';

configureLog({ quiet: true });

const TOKEN = 'a'.repeat(64);
const PHONE_KEY = 'k'.repeat(43);
const PHONE: Phone = { id: 'p1', name: 'Phone', keySha256: 'x', created: '2026-01-01' };
const REF = 'store/main';
const REMOTE = 'vm1:store/main';
// A machine known but never connected: out of reach.
const AWAY = 'vm2:store/main';
const CHAT = 'chat/x';
const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };
const VM2 = { id: 'vm2', host: 'dev@vm2.example.com', name: 'Far box' };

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

interface BootOptions {
	heartbeatMs?: number;
	maxStreams?: number;
	maxStreamsPerCaller?: number;
	phoneSweepMs?: number;
	flushMs?: number;
	runCrew?: RunSetupCommand;
	os?: Os;
	firstRun?: FirstRun;
	readClaude?: () => Promise<ApiClaudeStatus>;
}

// A main with a local workstream (two tasks, a died api server), a plain session with a task, a
// connected vm1 workstream with a task, an unreachable vm2 one, and one tool.
const boot = ({
	heartbeatMs,
	maxStreams,
	maxStreamsPerCaller,
	phoneSweepMs,
	flushMs = 5,
	runCrew,
	os,
	firstRun,
	readClaude,
}: BootOptions = {}): Booted => {
	const store = new Store();
	const effects: Effect[] = [];
	const phones = new Map([[PHONE_KEY, PHONE]]);
	const crew = createFakeCrew({ remotes: ['vm1'] });

	store.onEffect((effect) => {
		effects.push(effect);
	});

	const inputs: Input[] = [
		{ type: 'machines', machines: [VM1, VM2] },
		{
			type: 'worktrees',
			worktrees: [
				{
					...worktree(REF),
					root: `/work/${REF}`,
					tasks: [task(1), task(2, { status: 'done', closed: '2026-12-01T12:00:00Z' })],
				},
				{ ...worktree(CHAT), isChat: true, root: '/chat/x', tasks: [task(1)] },
				{ ...worktree(REMOTE), label: 'store/main', root: '/r', tasks: [task(1)] },
				{ ...worktree(AWAY), label: 'store/main' },
				{ ...worktree('setup'), isPinned: true },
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
			servers: [
				{ name: 'api', port: 4100, url: null, state: 'died', detail: 'exit 1' },
				{ name: 'web', port: 4200, url: 'http://localhost:4200', state: 'running', detail: null },
			],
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
		readHealth: () => ({}),
		runCrew: runCrew ?? crew.runCrew,
		...(os ? { os } : {}),
		...(firstRun ? { firstRun } : {}),
		...(readClaude ? { readClaude } : {}),
		findPhone: (key) => phones.get(key) ?? null,
		hasPhone: (id) => [...phones.values()].some((phone) => phone.id === id),
		apiFlushMs: flushMs,
		...(heartbeatMs ? { apiHeartbeatMs: heartbeatMs } : {}),
		...(maxStreamsPerCaller ? { apiMaxStreamsPerCaller: maxStreamsPerCaller } : {}),
		...(phoneSweepMs ? { phoneSweepMs } : {}),
		...(maxStreams ? { apiMaxStreams: maxStreams } : {}),
	});

	const origin = `http://localhost:${gateway.port}`;

	return { store, effects, base: `${origin}/api/v1`, origin, phones, crew };
};

const path = (...parts: string[]): string => parts.map(encodeURIComponent).join('/');

type Auth = 'cookie' | 'bearer' | 'phone-cookie' | 'phone-bearer' | 'bad-bearer+cookie' | 'none';

interface CallParams {
	booted: Booted;
	route: string;
	method?: string;
	body?: unknown;
	auth?: Auth;
	// null: no Origin header at all.
	origin?: string | null;
	headers?: Record<string, string>;
	rawBody?: BodyInit;
}

const call = ({
	booted,
	route,
	method = 'GET',
	body,
	auth = 'cookie',
	origin,
	headers: extra = {},
	rawBody,
}: CallParams) => {
	const headers: Record<string, string> = {};

	if (origin !== null) {
		headers.origin = origin ?? booted.origin;
	}

	if (auth === 'cookie' || auth === 'phone-cookie' || auth === 'bad-bearer+cookie') {
		headers.cookie = `${COOKIE_NAME}=${auth === 'phone-cookie' ? PHONE_KEY : TOKEN}`;
	}

	if (auth === 'bearer' || auth === 'phone-bearer') {
		headers.authorization = `Bearer ${auth === 'bearer' ? TOKEN : PHONE_KEY}`;
	}

	if (auth === 'bad-bearer+cookie') {
		headers.authorization = 'Bearer wrong';
	}

	if (body !== undefined) {
		headers['content-type'] = 'application/json';
	}

	const sent = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));

	return fetch(`${booted.base}${route ? `/${route}` : ''}`, {
		method,
		headers: { ...headers, ...extra },
		...(sent === undefined ? {} : { body: sent }),
	});
};

const post = (booted: Booted, route: string, body?: unknown) =>
	call({ booted, route, method: 'POST', ...(body === undefined ? {} : { body }) });

const errorOf = async (response: Response) => apiErrorSchema.parse(await response.json()).error;

const expectError = async (response: Response, status: number, code: ApiErrorCode) => {
	expect(response.status).toBe(status);
	expect((await errorOf(response)).code).toBe(code);
};

const expectAccepted = async (response: Response) => {
	expect(response.status).toBe(202);
	expect(acceptedSchema.parse(await response.json())).toEqual({ ok: true });
};

// Polls until the condition holds, for what the server settles on its own time (a stream it notices
// closed); a fixed sleep would be either slow or flaky.
const until = async (condition: () => boolean, timeoutMs = 2000): Promise<void> => {
	const deadline = Date.now() + timeoutMs;

	while (!condition() && Date.now() < deadline) {
		await Bun.sleep(2);
	}
};

const sessionPath = (ref: string, action: string) => `sessions/${path(ref)}/${action}`;

const question = (id: string): PendingAsk => ({
	id,
	ref: REF,
	at: 1,
	kind: 'question',
	input: {},
	questions: [{ question: 'Which?', options: [{ label: 'A' }], multiSelect: false }],
});

describe('auth', () => {
	it('no cookie, no bearer → 401 UNAUTHORIZED', async () => {
		await expectError(
			await call({ booted: boot(), route: 'sessions', auth: 'none' }),
			401,
			'UNAUTHORIZED',
		);
	});

	it('the page cookie, the token as bearer, a phone key either way → the list', async () => {
		const booted = boot();

		for (const auth of ['cookie', 'bearer', 'phone-cookie', 'phone-bearer'] as const) {
			expect((await call({ booted, route: 'sessions', auth })).status).toBe(200);
		}
	});

	it('a bad bearer beside a good cookie → 401: the bearer is what was presented', async () => {
		await expectError(
			await call({ booted: boot(), route: 'sessions', auth: 'bad-bearer+cookie' }),
			401,
			'UNAUTHORIZED',
		);
	});

	it('an unknown path without auth → 401, not 404', async () => {
		await expectError(
			await call({ booted: boot(), route: 'nope', auth: 'none' }),
			401,
			'UNAUTHORIZED',
		);
	});

	it('a removed phone → 401 on its next request', async () => {
		const booted = boot();

		booted.phones.clear();
		await expectError(
			await call({ booted, route: 'sessions', auth: 'phone-bearer' }),
			401,
			'UNAUTHORIZED',
		);
	});

	it('a cookie write from another origin → 403, nothing dispatched', async () => {
		const booted = boot();
		const seq = booted.store.state.seq;
		const response = await call({
			booted,
			route: sessionPath(REF, 'send'),
			method: 'POST',
			body: { text: 'run the tests' },
			origin: 'http://evil.example',
		});

		await expectError(response, 403, 'ORIGIN_NOT_ALLOWED');
		expect(booted.store.state.seq).toBe(seq);
	});

	it('a cookie write with no Origin, or a phone cookie from another origin → 403', async () => {
		const booted = boot();

		await expectError(
			await call({ booted, route: sessionPath(REF, 'interrupt'), method: 'POST', origin: null }),
			403,
			'ORIGIN_NOT_ALLOWED',
		);
		await expectError(
			await call({
				booted,
				route: sessionPath(REF, 'interrupt'),
				method: 'POST',
				auth: 'phone-cookie',
				origin: 'http://evil.example',
			}),
			403,
			'ORIGIN_NOT_ALLOWED',
		);
	});

	it('a cookie DELETE from another origin → 403, the queue unchanged', async () => {
		const booted = boot();

		await post(booted, sessionPath(AWAY, 'send'), { text: 'later' });

		const [queued] = booted.store.state.sessions[AWAY]!.queue;

		await expectError(
			await call({
				booted,
				route: `sessions/${path(AWAY)}/queue/${queued!.id}`,
				method: 'DELETE',
				origin: 'http://evil.example',
			}),
			403,
			'ORIGIN_NOT_ALLOWED',
		);
		expect(booted.store.state.sessions[AWAY]!.queue.map((each) => each.text)).toEqual(['later']);
	});

	it('an OPTIONS preflight, and any answer → no access-control-allow-* header', async () => {
		const booted = boot();
		const preflight = await call({
			booted,
			route: sessionPath(REF, 'send'),
			method: 'OPTIONS',
			auth: 'none',
			origin: 'http://evil.example',
			headers: {
				'access-control-request-method': 'POST',
				'access-control-request-headers': 'content-type',
			},
		});
		const answers = [
			preflight,
			await call({ booted, route: 'sessions', origin: 'http://evil.example' }),
			await call({ booted, route: 'sessions', auth: 'bearer', origin: 'http://evil.example' }),
			await post(booted, sessionPath(REF, 'send'), { text: 'go' }),
		];

		for (const response of answers) {
			const allowHeaders = [...response.headers.keys()].filter((name) =>
				name.toLowerCase().startsWith('access-control-allow-'),
			);

			expect(allowHeaders).toEqual([]);
		}

		expect(preflight.status).not.toBe(204);
	});

	it('a bearer write needs no origin', async () => {
		const response = await call({
			booted: boot(),
			route: sessionPath(REF, 'send'),
			method: 'POST',
			body: { text: 'run the tests' },
			auth: 'bearer',
			origin: 'http://elsewhere.example',
		});

		expect(response.status).toBe(202);
	});
});

describe('os', () => {
	const linked = (os: Partial<OsRoutes> = {}) =>
		boot({
			os: {
				readConfig: () => ({ missing: [] }),
				openSession: () => ({ ok: true, sessionId: 'abc' }),
				hasSession: () => false,
				...os,
			} as Os,
		});

	it('GET /os → the keys still missing by name, never cached', async () => {
		const booted = linked({ readConfig: () => ({ missing: ['jev'] }) });
		const response = await call({ booted, route: 'os' });

		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(osConfigSchema.parse(await response.json())).toEqual({
			missing: ['jev'],
			isPhone: false,
			isOnboarded: true,
			isSettingUp: false,
			version: 'dev',
		});
	});

	it('GET /os from a phone → says so', async () => {
		const response = await call({ booted: linked(), route: 'os', auth: 'phone-cookie' });

		expect(osConfigSchema.parse(await response.json()).isPhone).toBe(true);
	});

	it('GET /os signed out → 401', async () =>
		expect((await call({ booted: linked(), route: 'os', auth: 'none' })).status).toBe(401));

	it('read before crew listed anything → answers once it has: a first run is not missed', async () => {
		const firstRun = createFirstRun(new Store());
		const booted = boot({ os: { readConfig: () => ({ missing: [] }) } as unknown as Os, firstRun });
		const answer = call({ booted, route: 'os', auth: 'cookie' });

		await Bun.sleep(5);
		firstRun.noteListed([]);
		expect(await (await answer).json()).toMatchObject({ isOnboarded: false });
	});

	it('the first run: shown until it is finished, never on a phone', async () => {
		const firstRun = createFirstRun(new Store());
		const booted = boot({ os: { readConfig: () => ({ missing: [] }) } as unknown as Os, firstRun });
		const read = async (auth: Auth = 'cookie') =>
			osConfigSchema.parse(await (await call({ booted, route: 'os', auth })).json()).isOnboarded;

		firstRun.noteListed([]);
		expect(await read()).toBe(false);
		expect(await read('phone-cookie')).toBe(true);

		expect(
			(await call({ booted, route: 'onboarded', method: 'POST', auth: 'phone-cookie', body: {} }))
				.status,
		).not.toBe(200);
		expect(await read()).toBe(false);

		expect((await post(booted, 'onboarded')).status).toBe(200);
		expect(await read()).toBe(true);
	});

	it('POST /first-run → under way, for the Mac alone; a phone neither sees nor begins it', async () => {
		const firstRun = createFirstRun(new Store());
		const booted = boot({ os: { readConfig: () => ({ missing: [] }) } as unknown as Os, firstRun });
		const read = async (auth: Auth = 'cookie') =>
			osConfigSchema.parse(await (await call({ booted, route: 'os', auth })).json());

		firstRun.noteListed([]);
		expect(
			(await call({ booted, route: 'first-run', method: 'POST', auth: 'phone-cookie', body: {} }))
				.status,
		).not.toBe(200);
		expect(await read()).toMatchObject({ isOnboarded: false, isSettingUp: false });

		booted.store.dispatch({ type: 'worker_exited', ref: 'setup', error: 'no Claude Code' });
		booted.effects.length = 0;
		expect((await post(booted, 'first-run')).status).toBe(200);
		expect(await read()).toMatchObject({ isOnboarded: false, isSettingUp: true });
		expect(await read('phone-cookie')).toMatchObject({ isOnboarded: true, isSettingUp: false });
		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: 'setup' }),
		);
	});

	it('Crew renamed → refused, it keeps its name', async () => {
		const booted = boot();

		expect(
			(await call({ booted, route: 'sessions/setup/name', method: 'POST', body: { name: 'Bob' } }))
				.status,
		).toBe(400);
		expect(booted.store.state.names.setup).toBeUndefined();
	});

	it('POST /onboarded → a Crew that found no Claude Code at the server’s start starts now', async () => {
		const booted = boot({
			firstRun: createFirstRun(new Store()),
		});

		booted.store.dispatch({ type: 'worker_exited', ref: 'setup', error: 'no Claude Code' });
		booted.effects.length = 0;
		await post(booted, 'onboarded');

		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: 'setup' }),
		);
	});

	it('GET /claude → what this Mac has, never cached; not wired → 503', async () => {
		const booted = boot({ readClaude: async () => ({ isInstalled: true, isSignedIn: false }) });
		const response = await call({ booted, route: 'claude' });

		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({ isInstalled: true, isSignedIn: false });
	});

	it('GET /claude with nothing to ask → 503', async () =>
		expectError(await call({ booted: boot(), route: 'claude' }), 503, 'UNAVAILABLE'));

	it('no Chat here → 503', async () =>
		expectError(await call({ booted: boot(), route: 'os' }), 503, 'UNAVAILABLE'));

	it('POST /os/sessions → 201 with the id, owned by whoever asked from the origin it came from', async () => {
		const owners: SessionOwner[] = [];
		const booted = linked({
			openSession: (owner) => {
				owners.push(owner);

				return { ok: true, sessionId: 'abc' };
			},
		});
		const response = await post(booted, 'os/sessions', {});

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ sessionId: 'abc' });
		await call({ booted, route: 'os/sessions', method: 'POST', body: {}, auth: 'phone-bearer' });
		expect(owners.map((owner) => owner.phoneId)).toEqual([null, PHONE.id]);
		expect(owners[0]?.origin).toStartWith('http://localhost:');
	});

	it.each([
		['RATE_LIMITED', 429, 'RATE_LIMITED'],
		['FULL', 503, 'UNAVAILABLE'],
	] as const)('POST /os/sessions refused (%s) → %i %s', async (reason, status, code) =>
		expectError(
			await post(linked({ openSession: () => ({ ok: false, reason }) }), 'os/sessions', {}),
			status,
			code,
		),
	);

	it('POST /os/sessions from another origin → 403, nothing opened', async () => {
		let opened = 0;
		const booted = linked({
			openSession: () => {
				opened += 1;

				return { ok: true, sessionId: 'abc' };
			},
		});
		const response = await call({
			booted,
			route: 'os/sessions',
			method: 'POST',
			body: {},
			origin: 'https://evil.example',
		});

		expect(response.status).toBe(403);
		expect(opened).toBe(0);
	});

	it("GET /os/sessions/:id → 200 for the caller's own, 404 for anyone else's", async () => {
		const booted = linked({ hasSession: (id, phoneId) => id === 'abc' && phoneId === null });

		expect((await call({ booted, route: 'os/sessions/abc' })).status).toBe(200);
		await expectError(
			await call({ booted, route: 'os/sessions/abc', auth: 'phone-bearer' }),
			404,
			'SESSION_NOT_FOUND',
		);
	});
});

describe('the logs', () => {
	const TURN = {
		heard: 'Show the dev servers.',
		via: 'transcript',
		outcome: 'dev-servers',
		pick: 'p3.servers',
		confidence: 0.83,
		pane: 'session',
		dictating: false,
	};

	// Each test writes to its own file: what the route logged, as crew server logs reads it.
	const withLogFile = async (
		run: () => Promise<void>,
		cat = 'os-turn',
	): Promise<Record<string, unknown>[]> => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-turn-log-'));
		const file = join(dir, 'voiceos.log');

		configureLog({ file, quiet: true });

		try {
			await run();

			return readFileSync(file, 'utf8')
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line) as Record<string, unknown>)
				.filter((line) => line.cat === cat);
		} finally {
			configureLog({ quiet: true });
			rmSync(dir, { recursive: true, force: true });
		}
	};

	it('POST /log/turn → one os-turn line with the pick, the outcome and the pane', async () => {
		const booted = boot();
		const lines = await withLogFile(async () => {
			await expectAccepted(await post(booted, 'log/turn', TURN));
		});

		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ level: 'info', msg: 'turn', ...TURN, phone: null });
	});

	it('a turn that touched a dictation → its length only, even if the page sent the words', async () => {
		const booted = boot();
		const lines = await withLogFile(async () => {
			await expectAccepted(
				await post(booted, 'log/turn', {
					...TURN,
					heard: 'the words of a message',
					heardLength: 22,
					outcome: 'dictate',
					dictating: true,
				}),
			);
		});

		expect(lines[0]).toMatchObject({ heardLength: 22, outcome: 'dictate', dictating: true });
		expect(lines[0]).not.toHaveProperty('heard');
		expect(JSON.stringify(lines)).not.toContain('the words of a message');
	});

	it('POST /log/page → a client line that cannot pass itself off as another', async () => {
		const booted = boot();
		const lines = await withLogFile(async () => {
			await expectAccepted(
				await post(booted, 'log/page', {
					level: 'info',
					cat: 'mic',
					msg: 'x'.repeat(400),
					fields: { permission: 'granted', cat: 'server', phone: 'p9' },
				}),
			);
		}, 'client');

		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ area: 'mic', permission: 'granted', phone: null });
		expect(lines[0]?.msg).toHaveLength(300);
	});

	it('a page line with too much in it → its size only', async () => {
		const booted = boot();
		const lines = await withLogFile(async () => {
			await expectAccepted(
				await post(booted, 'log/page', {
					level: 'warn',
					cat: 'mic',
					msg: 'big',
					fields: { all: 'y'.repeat(3000) },
				}),
			);
		}, 'client');

		expect(lines[0]).not.toHaveProperty('all');
		expect(lines[0]?.fieldsDropped).toBeGreaterThan(3000);
	});

	it('an unknown field, a bad via, or another origin → refused, nothing logged', async () => {
		const booted = boot();
		const lines = await withLogFile(async () => {
			await expectError(
				await post(booted, 'log/turn', { ...TURN, reply: 'anything' }),
				400,
				'INVALID_BODY',
			);
			await expectError(await post(booted, 'log/turn', { ...TURN, via: 'x' }), 400, 'INVALID_BODY');
			expect(
				(
					await call({
						booted,
						route: 'log/turn',
						method: 'POST',
						body: TURN,
						origin: 'https://evil.example',
					})
				).status,
			).toBe(403);
		});

		expect(lines).toEqual([]);
	});
});

describe('the address', () => {
	it('bare /api/v1 and /api/v1/ → typed 404 signed in, 401 not', async () => {
		const booted = boot();

		for (const route of ['', '/']) {
			const url = `${booted.base}${route}`;

			await expectError(
				await fetch(url, { headers: { cookie: `${COOKIE_NAME}=${TOKEN}` } }),
				404,
				'NOT_FOUND',
			);
			await expectError(await fetch(url), 401, 'UNAUTHORIZED');
		}
	});

	it('a wrong method → 405 with Allow', async () => {
		const response = await call({ booted: boot(), route: 'tasks', method: 'DELETE' });

		await expectError(response, 405, 'METHOD_NOT_ALLOWED');
		expect(response.headers.get('allow')).toBe('GET, POST');
	});

	it('bad percent-encoding → 404', async () => {
		await expectError(await call({ booted: boot(), route: 'sessions/%E0%A4%A' }), 404, 'NOT_FOUND');
	});

	it('a ref named like an Object property → 404, never a 500', async () => {
		const booted = boot();

		await expectError(
			await call({ booted, route: 'sessions/constructor' }),
			404,
			'SESSION_NOT_FOUND',
		);
		await expectError(
			await call({ booted, route: `tasks/${path('constructor#1')}` }),
			404,
			'TASK_NOT_FOUND',
		);
		await expectError(
			await post(booted, `tasks/${path('toString#1')}/start`),
			404,
			'TASK_NOT_FOUND',
		);
		await expectError(
			await call({ booted, route: 'workstreams/constructor/servers' }),
			404,
			'WORKSTREAM_NOT_FOUND',
		);
		await expectError(
			await post(booted, sessionPath('__proto__', 'interrupt')),
			404,
			'SESSION_NOT_FOUND',
		);
	});
});

describe('bodies', () => {
	it('no JSON content type → 415', async () => {
		const response = await call({
			booted: boot(),
			route: sessionPath(REF, 'send'),
			method: 'POST',
			rawBody: '{"text":"hi"}',
			headers: { 'content-type': 'text/plain' },
		});

		await expectError(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
	});

	it('bad JSON → 400 INVALID_BODY', async () => {
		const response = await call({
			booted: boot(),
			route: sessionPath(REF, 'send'),
			method: 'POST',
			rawBody: '{"text":',
			headers: { 'content-type': 'application/json' },
		});

		await expectError(response, 400, 'INVALID_BODY');
	});

	it('over the limit, even chunked with no length → 413, nothing dispatched', async () => {
		const booted = boot();
		const seq = booted.store.state.seq;
		const big = new TextEncoder().encode(JSON.stringify({ text: 'x'.repeat(200_000) }));
		const chunked = new ReadableStream<Uint8Array>({
			start(controller) {
				for (let at = 0; at < big.length; at += 16_384) {
					controller.enqueue(big.slice(at, at + 16_384));
				}

				controller.close();
			},
		});

		for (const rawBody of [big, chunked]) {
			const response = await call({
				booted,
				route: sessionPath(REF, 'send'),
				method: 'POST',
				rawBody,
				headers: { 'content-type': 'application/json' },
			});

			await expectError(response, 413, 'BODY_TOO_LARGE');
		}

		expect(booted.store.state.seq).toBe(seq);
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
		expect(byRef[CHAT]).toMatchObject({ kind: 'chat' });
		expect(byRef[`${REF}#1`]).toMatchObject({ kind: 'task', workstream: REF });
	});

	it('one session → its asks and tasks, and no voice field in the raw answer', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });

		const raw = (await (await call({ booted, route: `sessions/${path(REF)}` })).json()) as Record<
			string,
			unknown
		>;
		const session = sessionSchema.parse(raw);

		expect(session.asks.map((ask) => ask.id)).toEqual(['ask-1']);
		expect(session.tasks.map((listed) => listed.ref)).toEqual([`${REF}#1`, `${REF}#2`]);

		for (const field of ['spokenInTurn', 'heldLine', 'voiceTurnAt', 'lineBeforeAsk']) {
			expect(raw).not.toHaveProperty(field);
		}
	});

	it("a plain session → its workstream's tasks", async () => {
		const booted = boot();
		const session = sessionSchema.parse(
			await (await call({ booted, route: `sessions/${path(CHAT)}` })).json(),
		);

		expect(session.tasks.map((listed) => listed.ref)).toEqual([`${CHAT}#1`]);
	});

	it("one session's runs → its sub-agents' transcripts, running or ended", async () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'subagent_started',
			ref: REF,
			taskId: 't1',
			agentType: 'Explore',
			description: 'find the retry',
			isBackground: false,
			toolUseId: 'tu1',
		});
		booted.store.dispatch({
			type: 'subagent_item',
			ref: REF,
			taskId: 't1',
			item: { kind: 'tool', name: 'Read', summary: 'Read src/pay.ts' },
		});

		const runs = sessionRunsSchema.parse(
			await (await call({ booted, route: sessionPath(REF, 'runs') })).json(),
		);

		expect(runs.subagents).toEqual([
			expect.objectContaining({ taskId: 't1', toolUseId: 'tu1', isRunning: true }),
		]);
		expect(runs.subagents[0]?.items.map((item) => item.kind)).toEqual(['tool']);
		expect(runs.peers).toEqual([]);

		booted.store.dispatch({ type: 'subagent_ended', ref: REF, taskId: 't1' });

		const ended = sessionRunsSchema.parse(
			await (await call({ booted, route: sessionPath(REF, 'runs') })).json(),
		);

		expect(ended.subagents[0]?.isRunning).toBe(false);
		await expectError(
			await call({ booted, route: sessionPath('nope/main', 'runs') }),
			404,
			'SESSION_NOT_FOUND',
		);
	});

	it("a permission ask → Claude Code's always-allow suggestions as it gave them", async () => {
		const booted = boot();
		const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }] };

		booted.store.dispatch({
			type: 'ask_opened',
			ask: { ...permissionAsk('ask-1'), suggestions: [rule] } as PendingAsk,
		});

		const { asks } = askListSchema.parse(await (await call({ booted, route: 'asks' })).json());

		expect(asks[0]).toMatchObject({ kind: 'permission', suggestions: [rule] });
	});

	it('an unknown session → 404 SESSION_NOT_FOUND', async () => {
		await expectError(
			await call({ booted: boot(), route: `sessions/${path('nope/main')}` }),
			404,
			'SESSION_NOT_FOUND',
		);
	});

	it('a page size out of range or not whole → 400 INVALID_QUERY', async () => {
		const booted = boot();

		for (const limit of ['0', '201', '2.5', 'many']) {
			await expectError(
				await call({ booted, route: `sessions/${path(REF)}?limit=${limit}` }),
				400,
				'INVALID_QUERY',
			);
		}
	});

	it('tasks → filtered by status and workstream; a bad status → 400', async () => {
		const booted = boot();
		const read = async (query: string) =>
			taskListSchema
				.parse(await (await call({ booted, route: `tasks${query}` })).json())
				.tasks.map((listed) => listed.ref);

		expect(await read('?workstream=store%2Fmain')).toEqual([`${REF}#1`, `${REF}#2`]);
		expect(await read('?status=open&workstream=store%2Fmain')).toEqual([`${REF}#1`]);
		expect(await read('?status=done')).toEqual([`${REF}#2`]);
		expect(await read(`?workstream=${encodeURIComponent(REMOTE)}`)).toEqual([`${REMOTE}#1`]);
		await expectError(await call({ booted, route: 'tasks?status=busy' }), 400, 'INVALID_QUERY');
	});

	it('one task → it; an unknown one → 404', async () => {
		const booted = boot();
		const found = taskSchema.parse(
			await (await call({ booted, route: `tasks/${path(`${REF}#2`)}` })).json(),
		);

		expect(found).toMatchObject({ ref: `${REF}#2`, isClosed: true, status: 'done' });
		await expectError(
			await call({ booted, route: `tasks/${path(`${REF}#9`)}` }),
			404,
			'TASK_NOT_FOUND',
		);
	});

	it('workstreams → main and plain, never a task or setup, with their servers', async () => {
		const booted = boot();
		const { workstreams } = workstreamListSchema.parse(
			await (await call({ booted, route: 'workstreams' })).json(),
		);

		expect(workstreams.map((listed) => listed.ref).sort()).toEqual(
			[CHAT, REF, REMOTE, AWAY].sort(),
		);
		expect(workstreams.find((listed) => listed.ref === REF)).toMatchObject({
			openTasks: 1,
			servers: [{ name: 'api' }, { name: 'web' }],
		});
	});

	it('machines, tools and asks → their lists', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });

		const { machines } = machineListSchema.parse(
			await (await call({ booted, route: 'machines' })).json(),
		);
		const { tools } = toolListSchema.parse(await (await call({ booted, route: 'tools' })).json());
		const { asks } = askListSchema.parse(await (await call({ booted, route: 'asks' })).json());

		expect(machines.map(({ id, status }) => ({ id, status }))).toEqual([
			{ id: 'vm1', status: 'connected' },
			{ id: 'vm2', status: 'connecting' },
		]);
		expect(tools).toEqual([{ id: 'review', name: 'Review', prompt: 'Review the diff.' }]);
		expect(asks.map((ask) => ask.id)).toEqual(['ask-1']);
	});

	it("groups → the groups over the active set, in the developer's order", async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'activate', ref: CHAT });
		booted.store.dispatch({
			type: 'create_group',
			refs: [REF, CHAT],
			name: 'work',
		});

		const listed = groupListSchema.parse(await (await call({ booted, route: 'groups' })).json());

		expect(listed.groups).toEqual([{ id: 'g1', name: 'work', members: [REF, CHAT], size: 2 }]);
		expect(listed.active).toEqual([REF, REMOTE, CHAT]);
	});

	it("a workstream's servers → its list; a task ref → 404", async () => {
		const booted = boot();
		const servers = devServersSchema.parse(
			await (await call({ booted, route: `workstreams/${path(REF)}/servers` })).json(),
		);

		expect(servers.servers.map((server) => server.name)).toEqual(['api', 'web']);
		await expectError(
			await call({ booted, route: `workstreams/${path(`${REF}#1`)}/servers` }),
			404,
			'WORKSTREAM_NOT_FOUND',
		);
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

	it('dev logs crew refuses, or answers with no log → 502 CREW_FAILED; a flag as a name → 400', async () => {
		const booted = boot();

		booted.crew.setDevLogs('api', { refuse: 'Error: no server api' });
		await expectError(
			await call({ booted, route: `workstreams/${path(REF)}/servers/api/logs` }),
			502,
			'CREW_FAILED',
		);
		await expectError(
			await call({ booted, route: `workstreams/${path(REF)}/servers/--all/logs` }),
			400,
			'INVALID_QUERY',
		);

		const garbled = boot({
			runCrew: () =>
				Promise.resolve({ kind: 'ran', result: { code: 0, stdout: 'not json', stderr: '' } }),
		});

		await expectError(
			await call({ booted: garbled, route: `workstreams/${path(REF)}/servers/api/logs` }),
			502,
			'CREW_FAILED',
		);
	});
});

const effectsOf = (booted: Booted, type: Effect['type']) =>
	booted.effects.filter((effect) => effect.type === type);

describe('session actions', () => {
	it('send → the session gets the words, as from the page', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, sessionPath(REF, 'send'), { text: 'run the tests' }));
		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', ref: REF, text: 'run the tests' }),
		);
	});

	it('send to a remote session → its effect routed to that machine', async () => {
		const booted = boot();

		await post(booted, sessionPath(REMOTE, 'send'), { text: 'deploy it' });

		const [sent] = effectsOf(booted, 'worker_send');

		expect(sent && routeEffect(sent)).toMatchObject({
			kind: 'remote',
			machine: 'vm1',
			effect: { type: 'worker_send', ref: 'store/main', text: 'deploy it' },
		});
	});

	it('send to a machine out of reach → 202 queued; what the reducer gates there → 503', async () => {
		const booted = boot();
		const response = await post(booted, sessionPath(AWAY, 'send'), { text: 'later' });

		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({ ok: true, queued: true });
		expect(booted.store.state.sessions[AWAY]?.queue.map((queued) => queued.text)).toEqual([
			'later',
		]);
		await expectError(await post(booted, sessionPath(AWAY, 'interrupt')), 503, 'UNAVAILABLE');
		await expectError(
			await post(booted, `workstreams/${path(AWAY)}/servers/start`),
			503,
			'UNAVAILABLE',
		);

		const [queued] = booted.store.state.sessions[AWAY]!.queue;

		await expectError(
			await post(booted, `sessions/${path(AWAY)}/queue/${queued!.id}/send-now`),
			503,
			'UNAVAILABLE',
		);
		await expectError(
			await call({ booted, route: `workstreams/${path(AWAY)}/servers/api/logs` }),
			503,
			'UNAVAILABLE',
		);
		expect(booted.crew.calls.filter((made) => made.command.type === 'dev_logs')).toEqual([]);
	});

	it('out of reach, what the page may still do → taken: take back, rename, mode, activate', async () => {
		const booted = boot();

		await post(booted, sessionPath(AWAY, 'send'), { text: 'later' });

		const [queued] = booted.store.state.sessions[AWAY]!.queue;

		await expectAccepted(
			await call({ booted, route: `sessions/${path(AWAY)}/queue/${queued!.id}`, method: 'DELETE' }),
		);
		expect(booted.store.state.sessions[AWAY]!.queue).toEqual([]);
		await expectAccepted(await post(booted, sessionPath(AWAY, 'name'), { name: 'Far' }));
		await expectAccepted(await post(booted, sessionPath(AWAY, 'mode'), { mode: 'plan' }));
		await expectAccepted(await post(booted, sessionPath(AWAY, 'activate')));
		expect(booted.store.state.active).toContain(AWAY);
	});

	it('send to an inactive session → 202 queued, and it is activated, as from the page', async () => {
		const booted = boot();
		const response = await post(booted, sessionPath(CHAT, 'send'), { text: 'hello' });

		expect(await response.json()).toEqual({ ok: true, queued: true });
		expect(booted.store.state.active).toContain(CHAT);
	});

	it('send while an ask is open → 409 ASK_WAITING: words never answer it', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await expectError(
			await post(booted, sessionPath(REF, 'send'), { text: 'yes' }),
			409,
			'ASK_WAITING',
		);
		expect(booted.store.state.asks.map((ask) => ask.id)).toEqual(['ask-1']);
		expect(effectsOf(booted, 'resolve_ask')).toEqual([]);
	});

	it('"by the way" to a working session → asked aside, the turn not disturbed', async () => {
		const booted = boot();

		await post(booted, sessionPath(REF, 'send'), { text: 'run the tests' });
		expect(booted.store.state.sessions[REF]?.status).toBe('running');
		await expectAccepted(
			await post(booted, sessionPath(REF, 'send'), { text: 'by the way, which port?' }),
		);
		expect(booted.store.state.sessions[REF]?.stream.at(-1)).toMatchObject({
			kind: 'aside',
			question: 'by the way, which port?',
		});
	});

	it('interrupt, model, mode → the page actions', async () => {
		const booted = boot();

		await post(booted, sessionPath(REF, 'send'), { text: 'work' });
		await expectAccepted(await post(booted, sessionPath(REF, 'interrupt')));
		expect(effectsOf(booted, 'worker_interrupt')).toHaveLength(1);
		await expectAccepted(await post(booted, sessionPath(REF, 'model'), { model: 'opus' }));
		expect(booted.effects).toContainEqual({ type: 'worker_set_model', ref: REF, model: 'opus' });
		await expectAccepted(await post(booted, sessionPath(REF, 'mode'), { mode: 'plan' }));
		expect(booted.store.state.modes[REF]?.mode).toBe('plan');
	});

	it('a bad model or mode → 400 INVALID_BODY', async () => {
		const booted = boot();

		await expectError(
			await post(booted, sessionPath(REF, 'mode'), { mode: 'bypassPermissions' }),
			400,
			'INVALID_BODY',
		);
		await expectError(
			await post(booted, sessionPath(REF, 'model'), { model: 'a b' }),
			400,
			'INVALID_BODY',
		);
	});

	it('name "" for a session already off the list → its name is freed; with no name → 404', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'names_loaded', names: { 'chat/gone': 'notes' } });
		await expectAccepted(await post(booted, sessionPath('chat/gone', 'name'), { name: '' }));
		expect(booted.store.state.names).toEqual({});
		await expectError(
			await post(booted, sessionPath('chat/gone', 'name'), { name: '' }),
			404,
			'SESSION_NOT_FOUND',
		);
	});

	it('name → set; "" → cleared; another session\'s name → 409 NAME_TAKEN', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, sessionPath(REF, 'name'), { name: 'Shop' }));
		expect(booted.store.state.names[REF]).toBe('Shop');
		await expectAccepted(await post(booted, sessionPath(REF, 'name'), { name: '' }));
		expect(booted.store.state.names[REF]).toBeUndefined();
		booted.store.dispatch({ type: 'rename_session', ref: REMOTE, name: 'Builder' });
		await expectError(
			await post(booted, sessionPath(REF, 'name'), { name: 'builder' }),
			409,
			'NAME_TAKEN',
		);
	});

	it('a waiting file taken off → gone from the session; twice → 404 ATTACHMENT_NOT_FOUND', async () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'attachment_added',
			ref: REF,
			attachment: { id: 'f1', name: 'shot.png', kind: 'image', bytes: 10 },
		});

		const route = `sessions/${path(REF)}/attachments/f1`;

		await expectAccepted(await call({ booted, route, method: 'DELETE' }));
		expect(booted.store.state.attachments[REF]).toBeUndefined();
		await expectError(await call({ booted, route, method: 'DELETE' }), 404, 'ATTACHMENT_NOT_FOUND');
	});

	it('activate and deactivate a workstream → in and out of the active set', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, sessionPath(CHAT, 'activate')));
		expect(booted.store.state.active).toContain(CHAT);
		await expectAccepted(await post(booted, sessionPath(CHAT, 'deactivate')));
		expect(booted.store.state.active).not.toContain(CHAT);
	});

	it('activate a workstream made moments ago → held, and active once crew lists it; no such machine → 404', async () => {
		const booted = boot();
		const made = 'store-front/search';

		await expectAccepted(await post(booted, sessionPath(made, 'activate')));
		expect(effectsOf(booted, 'refresh_worktrees').length).toBeGreaterThan(0);
		expect(booted.store.state.active).not.toContain(made);

		const { sessions } = booted.store.state;

		booted.store.dispatch({
			type: 'worktrees',
			worktrees: [...Object.keys(sessions).filter((ref) => !ref.includes('#')), made].map(
				(ref) => ({
					...worktree(ref),
					isPinned: ref === 'setup',
				}),
			),
		});
		expect(booted.store.state.active).toContain(made);
		await expectError(
			await post(booted, sessionPath('nowhere:store-front/search', 'activate')),
			404,
			'SESSION_NOT_FOUND',
		);
	});

	it.each(['chat/gone', 'vm1:chat/gone', 'check/signals'])(
		'activate %s, which crew never lists → 404, nothing held',
		async (ref) => {
			const booted = boot();

			await expectError(await post(booted, sessionPath(ref, 'activate')), 404, 'SESSION_NOT_FOUND');
			expect(booted.store.state.pendingActivations).toEqual([]);
		},
	);

	it('activate a task, or deactivate the Crew session → 404, the active set as it was', async () => {
		const booted = boot();

		const before = booted.store.state.active;

		await expectError(
			await post(booted, sessionPath(`${REF}#1`, 'activate')),
			404,
			'WORKSTREAM_NOT_FOUND',
		);
		await expectError(
			await post(booted, sessionPath('setup', 'deactivate')),
			404,
			'WORKSTREAM_NOT_FOUND',
		);
		expect(booted.store.state.active).toEqual(before);
	});

	it('a queued message: send now twice → it goes once; sent → 404; take back another → gone', async () => {
		const booted = boot();

		await post(booted, sessionPath(REF, 'send'), { text: 'first' });
		await post(booted, sessionPath(REF, 'send'), { text: 'second' });
		await post(booted, sessionPath(REF, 'send'), { text: 'third' });

		const [second, third] = booted.store.state.sessions[REF]!.queue;
		const now = `sessions/${path(REF)}/queue/${second!.id}/send-now`;

		// The running turn is interrupted for it: it waits at the head until that turn ends.
		await expectAccepted(await post(booted, now));
		await expectAccepted(await post(booted, now));
		expect(
			booted.store.state.sessions[REF]!.queue.filter((queued) => queued.id === second!.id),
		).toHaveLength(1);
		booted.store.dispatch({ type: 'turn_ended', ref: REF, costUsd: 0, text: '' });
		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', text: 'second' }),
		);
		await expectError(await post(booted, now), 404, 'QUEUED_NOT_FOUND');

		const back = `sessions/${path(REF)}/queue/${third!.id}`;

		await expectAccepted(await call({ booted, route: back, method: 'DELETE' }));
		expect(booted.store.state.sessions[REF]!.queue).toEqual([]);
		await expectError(
			await call({ booted, route: back, method: 'DELETE' }),
			404,
			'QUEUED_NOT_FOUND',
		);
	});
});

describe('reload', () => {
	it('a running session → its Claude reads its plugins again, forced when asked', async () => {
		const booted = boot();

		await expectAccepted(
			await post(booted, sessionPath(REF, 'reload'), { kind: 'plugins', force: true }),
		);
		expect(booted.effects).toContainEqual({
			type: 'worker_reload',
			ref: REF,
			kind: 'plugins',
			force: true,
		});
	});

	it('a stopped session → 409, no notice left in it', async () => {
		const booted = boot();

		await expectError(
			await post(booted, sessionPath(CHAT, 'reload'), { kind: 'skills' }),
			409,
			'NOT_RUNNING',
		);
		expect(booted.store.state.sessions[CHAT]?.stream).toEqual([]);
	});
});

describe('debug notes', () => {
	it('a note from a session → saved with that session', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, 'debug-notes', { text: 'it froze', ref: REF }));
		expect(booted.effects).toEqual([{ type: 'save_debug_note', text: 'it froze', ref: REF }]);
	});

	it('a session that is gone → 404; no words → 400', async () => {
		const booted = boot();

		await expectError(
			await post(booted, 'debug-notes', { text: 'x', ref: 'gone/main' }),
			404,
			'SESSION_NOT_FOUND',
		);
		await expectError(await post(booted, 'debug-notes', { text: '  ' }), 400, 'INVALID_BODY');
	});
});

describe('groups', () => {
	const groupsOf = ({ store }: Booted) => store.state.groups.map(({ name, refs }) => [name, refs]);

	const grouped = async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'activate', ref: CHAT });
		await expectAccepted(await post(booted, 'groups', { name: 'Shop', refs: [REF, REMOTE] }));

		return booted;
	};

	it('two active sessions → a group', async () => {
		const booted = await grouped();

		expect(booted.store.state.groups).toEqual([{ id: 'g1', name: 'Shop', refs: [REF, REMOTE] }]);
	});

	it.each<[string, unknown, number, ApiErrorCode]>([
		['the same session twice', { name: 'x', refs: [REF, REF] }, 400, 'INVALID_BODY'],
		['a blank name', { name: '  ', refs: [REF, REMOTE] }, 400, 'INVALID_BODY'],
		['one not active', { name: 'x', refs: [REF, CHAT] }, 409, 'NOT_ACTIVE'],
		['one that is unknown', { name: 'x', refs: ['gone/main', REF] }, 409, 'NOT_ACTIVE'],
	])('%s → refused, no group', async (_name, body, status, code) => {
		const booted = boot();

		await expectError(await post(booted, 'groups', body), status, code);
		expect(booted.store.state.groups).toEqual([]);
	});

	it.each([
		['first', [REF, CHAT]],
		['second', [CHAT, REF]],
	])('a new group whose %s session is in another → it moves over', async (_name, refs) => {
		const booted = await grouped();

		booted.store.dispatch({ type: 'join_group', id: 'g1', ref: CHAT });
		booted.store.dispatch({ type: 'leave_group', ref: CHAT });
		await expectAccepted(await post(booted, 'groups', { name: 'New', refs }));
		// The first group was left with one member, so it is gone.
		expect(groupsOf(booted).map(([name]) => name)).toEqual(['New']);
		expect(groupsOf(booted)[0]?.[1]).toEqual(expect.arrayContaining([REF, CHAT]));
	});

	it('both in the same group → a group of just those two', async () => {
		const booted = await grouped();

		await expectAccepted(await post(booted, 'groups', { name: 'New', refs: [REF, REMOTE] }));
		expect(groupsOf(booted).map(([name]) => name)).toEqual(['New']);
	});

	it('renamed, joined, left, taken apart → the groups follow', async () => {
		const booted = await grouped();

		await expectAccepted(await post(booted, 'groups/g1', { name: 'Store' }));
		await expectAccepted(await post(booted, 'groups/g1/members', { ref: CHAT }));
		expect(booted.store.state.groups[0]).toMatchObject({
			name: 'Store',
			refs: [REF, REMOTE, CHAT],
		});
		await expectAccepted(
			await call({ booted, route: `groups/g1/members/${path(REF)}`, method: 'DELETE' }),
		);
		expect(booted.store.state.groups[0]?.refs).toEqual([REMOTE, CHAT]);
		await expectAccepted(await call({ booted, route: 'groups/g1', method: 'DELETE' }));
		expect(booted.store.state.groups).toEqual([]);
		expect(booted.store.state.active).toEqual(expect.arrayContaining([REF, REMOTE, CHAT]));
	});

	it.each<[string, string, string, unknown]>([
		['renaming', 'POST', 'groups/g9', { name: 'x' }],
		['taking apart', 'DELETE', 'groups/g9', undefined],
		['joining', 'POST', 'groups/g9/members', { ref: CHAT }],
		['leaving', 'DELETE', `groups/g9/members/${path(REF)}`, undefined],
	])('%s a group that is gone → 404', async (_name, method, route, body) => {
		await expectError(
			await call({ booted: await grouped(), route, method, body }),
			404,
			'GROUP_NOT_FOUND',
		);
	});

	it('taking out a session that moved to another group → 404, it stays there', async () => {
		const booted = await grouped();

		await expectError(
			await call({ booted, route: `groups/g1/members/${path(CHAT)}`, method: 'DELETE' }),
			404,
			'SESSION_NOT_FOUND',
		);
		expect(booted.store.state.groups[0]?.refs).toEqual([REF, REMOTE]);
	});
});

describe('starting a plain session', () => {
	const started = (stdout = '{"id":"3fa9c1","dir":"/work","name":"research"}') => {
		const asked: Parameters<RunSetupCommand>[] = [];
		const booted = boot({
			runCrew: async (...call) => {
				asked.push(call);

				return { kind: 'ran', result: { code: 0, stdout, stderr: '' } };
			},
		});

		return { booted, asked };
	};

	it('here, with a folder and a name → crew makes it, and it is activated once listed', async () => {
		const { booted, asked } = started();
		const response = await post(booted, 'sessions', {
			machine: 'local',
			dir: '/work',
			name: ' research ',
		});

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ ref: 'chat/3fa9c1' });
		expect(asked).toEqual([['local', { type: 'chat_add', dir: '/work', name: 'research' }]]);
		expect(booted.store.state.pendingActivations.map(({ ref }) => ref)).toEqual(['chat/3fa9c1']);
	});

	it('on another machine → made there, its ref carries the machine', async () => {
		const { booted, asked } = started();

		expect(await (await post(booted, 'sessions', { machine: 'vm1' })).json()).toEqual({
			ref: 'vm1:chat/3fa9c1',
		});
		expect(asked).toEqual([['vm1', { type: 'chat_add' }]]);
	});

	it.each<[string, unknown, number, ApiErrorCode]>([
		['a machine out of reach', { machine: 'vm2' }, 503, 'UNAVAILABLE'],
		['a machine crew does not know', { machine: 'vm9' }, 400, 'INVALID_BODY'],
		['a name another session has', { machine: 'local', name: 'shop' }, 409, 'NAME_TAKEN'],
		['a name of no letters', { machine: 'local', name: '…' }, 400, 'INVALID_BODY'],
	])('%s → refused, crew is not asked', async (_name, body, status, code) => {
		const { booted, asked } = started();

		booted.store.dispatch({ type: 'rename_session', ref: REF, name: 'Shop' });
		await expectError(await post(booted, 'sessions', body), status, code);
		expect(asked).toEqual([]);
	});

	it('a name whose session is still being made → 409; free again once crew refused it', async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		let asks = 0;
		const booted = boot({
			runCrew: async () => {
				asks += 1;
				await promise;

				return { kind: 'ran', result: { code: 1, stdout: '', stderr: 'Error: no folder' } };
			},
		});
		const first = post(booted, 'sessions', { machine: 'local', name: 'Research' });

		await Bun.sleep(5);
		await expectError(
			await post(booted, 'sessions', { machine: 'local', name: 'research' }),
			409,
			'NAME_TAKEN',
		);
		resolve();
		await expectError(await first, 502, 'CREW_FAILED');
		await expectError(
			await post(booted, 'sessions', { machine: 'local', name: 'research' }),
			502,
			'CREW_FAILED',
		);
		expect(asks).toBe(2);
	});

	it('made, and its machine has not listed it yet → its name is still taken', async () => {
		const { booted, asked } = started();
		const body = { machine: 'vm1', name: 'research' };

		expect((await post(booted, 'sessions', body)).status).toBe(201);
		await expectError(await post(booted, 'sessions', body), 409, 'NAME_TAKEN');
		expect(asked).toHaveLength(1);
	});

	it('crew answers something else → 502, nothing activated', async () => {
		const { booted } = started('made it');

		await expectError(await post(booted, 'sessions', { machine: 'local' }), 502, 'CREW_FAILED');
		expect(booted.store.state.pendingActivations).toEqual([]);
	});
});

describe('what the reducer would ignore → refused, never 202', () => {
	it('an interrupt for a session not working → 409 NOT_RUNNING', async () => {
		await expectError(await post(boot(), sessionPath(REF, 'interrupt')), 409, 'NOT_RUNNING');
	});

	it("a setup session's mode → 409 MODE_FIXED, and no notice left on it", async () => {
		const booted = boot();
		const before = booted.store.state.sessions.setup?.stream.length;

		await expectError(
			await post(booted, sessionPath('setup', 'mode'), { mode: 'plan' }),
			409,
			'MODE_FIXED',
		);
		expect(booted.store.state.sessions.setup?.stream.length).toBe(before);
	});

	it('a rename to its own name → 409 NAME_UNCHANGED; to a name with no letter or digit → 400', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, sessionPath(REF, 'name'), { name: 'Store' }));
		await expectError(
			await post(booted, sessionPath(REF, 'name'), { name: 'Store' }),
			409,
			'NAME_UNCHANGED',
		);
		await expectError(
			await post(booted, sessionPath(REF, 'name'), { name: '!!!' }),
			400,
			'INVALID_BODY',
		);
		expect(booted.store.state.names[REF]).toBe('Store');
	});
});

describe('a session out of reach', () => {
	// Every write route on AWAY: none may answer 202 and then leave a "not done" notice.
	const WRITES: { name: string; route: string; body?: unknown }[] = [
		{ name: 'send', route: sessionPath(AWAY, 'send'), body: { text: 'later' } },
		{ name: 'interrupt', route: sessionPath(AWAY, 'interrupt') },
		{ name: 'model', route: sessionPath(AWAY, 'model'), body: { model: 'claude-opus-5-5' } },
		{ name: 'mode', route: sessionPath(AWAY, 'mode'), body: { mode: 'plan' } },
		{ name: 'name', route: sessionPath(AWAY, 'name'), body: { name: 'Far' } },
		{ name: 'reload', route: sessionPath(AWAY, 'reload'), body: { kind: 'plugins' } },
		{ name: 'activate', route: sessionPath(AWAY, 'activate') },
		{ name: 'deactivate', route: sessionPath(AWAY, 'deactivate') },
		{ name: 'servers start', route: `workstreams/${path(AWAY)}/servers/start` },
		{ name: 'servers stop', route: `workstreams/${path(AWAY)}/servers/stop` },
		{ name: 'servers restart', route: `workstreams/${path(AWAY)}/servers/restart` },
		{ name: 'fix', route: `workstreams/${path(AWAY)}/servers/api/fix` },
		{
			name: 'answer',
			route: 'asks/far-ask/answer',
			body: { kind: 'permission', decision: 'allow' },
		},
	];

	it.each(WRITES)(
		'$name → 503, or 202 with nothing left "not done"',
		async ({ name, route, body }) => {
			const booted = boot();

			if (name === 'answer') {
				booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('far-ask', AWAY) });
			}

			booted.store.dispatch({
				type: 'dev_servers',
				ref: AWAY,
				servers: [{ name: 'api', port: 4100, url: null, state: 'died', detail: 'exit 1' }],
				isSettled: true,
			});

			const response = await post(booted, route, body);
			const notices = booted.store.state.sessions[AWAY]!.stream.filter(
				(item) => item.kind === 'notice' && item.text.includes('not done'),
			);

			expect([202, 503]).toContain(response.status);
			expect(notices).toEqual([]);

			if (response.status === 503) {
				expect((await errorOf(response)).code).toBe('UNAVAILABLE');
			}
		},
	);

	it('a blocked call there allowed → 503, the card still waiting', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'denied', ref: AWAY, toolName: 'Bash', summary: 'rm -rf build' });

		const [denial] = booted.store.state.denials;

		await expectError(await post(booted, `denials/${path(denial!.id)}/allow`), 503, 'UNAVAILABLE');
		expect(booted.store.state.denials).toHaveLength(1);
	});
});

describe('answers', () => {
	const answer = (booted: Booted, id: string, body: unknown) =>
		post(booted, `asks/${path(id)}/answer`, body);

	it('an answer → resolves its ask; the same answer again → 409 ASK_NOT_OPEN', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await expectAccepted(await answer(booted, 'ask-1', { kind: 'permission', decision: 'allow' }));
		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'resolve_ask', askId: 'ask-1' }),
		);
		await expectError(
			await answer(booted, 'ask-1', { kind: 'permission', decision: 'allow' }),
			409,
			'ASK_NOT_OPEN',
		);
	});

	it('two answers at once → one 202, one 409, one resolve', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });

		const statuses = await Promise.all([
			answer(booted, 'ask-1', { kind: 'permission', decision: 'allow' }),
			answer(booted, 'ask-1', { kind: 'permission', decision: 'deny' }),
		]).then((responses) => responses.map((response) => response.status).sort());

		expect(statuses).toEqual([202, 409]);
		expect(effectsOf(booted, 'resolve_ask')).toHaveLength(1);
	});

	it('a stale answer after the next ask opened → 409, the new ask still open', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await answer(booted, 'ask-1', { kind: 'permission', decision: 'allow' });
		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-2') });
		await expectError(
			await answer(booted, 'ask-1', { kind: 'permission', decision: 'deny' }),
			409,
			'ASK_NOT_OPEN',
		);
		expect(booted.store.state.asks.map((ask) => ask.id)).toEqual(['ask-2']);
		expect(effectsOf(booted, 'resolve_ask')).toHaveLength(1);
	});

	it('an answer of the wrong kind → 409 ASK_KIND_MISMATCH, the ask still open', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await expectError(
			await answer(booted, 'ask-1', { kind: 'plan', isApproved: true }),
			409,
			'ASK_KIND_MISMATCH',
		);
		expect(booted.store.state.asks.map((ask) => ask.id)).toEqual(['ask-1']);
	});

	it('a question: answers and decline together → 400; declined → denied', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: question('q-1') });
		await expectError(
			await answer(booted, 'q-1', { kind: 'question', answers: { 'Which?': 'A' }, decline: true }),
			400,
			'INVALID_BODY',
		);
		await expectAccepted(await answer(booted, 'q-1', { kind: 'question', decline: true }));
		expect(booted.effects).toContainEqual(
			expect.objectContaining({
				type: 'resolve_ask',
				askId: 'q-1',
				result: expect.objectContaining({ behavior: 'deny' }),
			}),
		);
	});

	it('a secret request → answered and closed', async () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 's-1',
				ref: REF,
				at: 1,
				kind: 'secret',
				to: CHAT,
				fromLabel: 'a',
				toLabel: 'b',
				what: 'API_KEY',
				requestId: 'r1',
			},
		});
		await expectAccepted(await answer(booted, 's-1', { kind: 'secret', isApproved: false }));
		expect(booted.store.state.asks).toEqual([]);
	});

	it('a secret held on a machine out of reach → 503, whoever asked', async () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 's-2',
				ref: REF,
				at: 1,
				kind: 'secret',
				to: AWAY,
				fromLabel: 'a',
				toLabel: 'b',
				what: 'API_KEY',
				requestId: 'r2',
			},
		});
		await expectError(
			await answer(booted, 's-2', { kind: 'secret', isApproved: true }),
			503,
			'UNAVAILABLE',
		);
	});

	it("a remote session's ask → its resolve routed to that machine", async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('vm1:ask-9', REMOTE) });
		await expectAccepted(
			await answer(booted, 'vm1:ask-9', { kind: 'permission', decision: 'allow' }),
		);

		const [resolved] = effectsOf(booted, 'resolve_ask');

		expect(resolved && routeEffect(resolved)).toMatchObject({
			kind: 'remote',
			machine: 'vm1',
			effect: { askId: 'ask-9', ref: 'store/main' },
		});
	});

	it('a blocked call allowed once; twice → 404 DENIAL_NOT_FOUND', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'denied', ref: REF, toolName: 'Bash', summary: 'rm -rf build' });

		const [denial] = booted.store.state.denials;
		const route = `denials/${path(denial!.id)}/allow`;

		await expectAccepted(await post(booted, route));
		await expectError(await post(booted, route), 404, 'DENIAL_NOT_FOUND');
	});

	it('a blocked call left blocked → gone for every device; twice → 404 DENIAL_NOT_FOUND', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'denied', ref: REF, toolName: 'Bash', summary: 'rm -rf build' });

		const [denial] = booted.store.state.denials;
		const route = `denials/${path(denial!.id)}/dismiss`;
		const listed = denialListSchema.parse(await (await call({ booted, route: 'denials' })).json());

		expect(listed.denials).toEqual([expect.objectContaining({ id: denial!.id, ref: REF })]);

		await expectAccepted(await post(booted, route));
		expect(booted.store.state.denials).toEqual([]);
		expect(effectsOf(booted, 'resolve_ask')).toEqual([]);
		await expectError(await post(booted, route), 404, 'DENIAL_NOT_FOUND');
	});
});

describe('tasks and tools', () => {
	const crewCommands = (booted: Booted) =>
		effectsOf(booted, 'crew_task').map(
			(effect) => (effect as Extract<Effect, { type: 'crew_task' }>).command,
		);

	it('create → crew task add on that workstream, body and fork carried', async () => {
		const booted = boot();

		await expectAccepted(
			await post(booted, 'tasks', {
				workstream: REF,
				title: 'Fix the flaky test',
				body: 'It times out.',
				forkMain: true,
			}),
		);
		expect(crewCommands(booted)).toEqual([
			{
				type: 'task_add',
				ref: REF,
				title: 'Fix the flaky test',
				body: 'It times out.',
				fork_main: true,
			},
		]);
	});

	it('create on a task, or a title that reads as a flag → refused', async () => {
		const booted = boot();

		await expectError(
			await post(booted, 'tasks', { workstream: `${REF}#1`, title: 'x' }),
			404,
			'WORKSTREAM_NOT_FOUND',
		);
		await expectError(
			await post(booted, 'tasks', { workstream: REF, title: '--all' }),
			400,
			'INVALID_BODY',
		);
	});

	it('start, stop, close an open task → the page actions', async () => {
		const booted = boot();
		const ref = path(`${REF}#1`);

		await expectAccepted(await post(booted, `tasks/${ref}/start`));
		expect(effectsOf(booted, 'worker_start')).toContainEqual(
			expect.objectContaining({ ref: `${REF}#1` }),
		);
		await expectAccepted(await post(booted, `tasks/${ref}/stop`));
		await expectAccepted(await post(booted, `tasks/${ref}/close`));
		expect(crewCommands(booted).map((command) => command.type)).toContain('task_close');
	});

	it('hand over or start a closed task → 409; stop it → taken', async () => {
		const booted = boot();
		const ref = path(`${REF}#2`);

		await expectError(await post(booted, `tasks/${ref}/hand`), 409, 'TASK_CLOSED');
		await expectError(await post(booted, `tasks/${ref}/start`), 409, 'TASK_CLOSED');
		await expectAccepted(await post(booted, `tasks/${ref}/stop`));
	});

	it('an unknown task → 404', async () => {
		await expectError(await post(boot(), `tasks/${path(`${REF}#7`)}/start`), 404, 'TASK_NOT_FOUND');
	});

	it("a remote task's start → its worker started on that machine", async () => {
		const booted = boot();

		await expectAccepted(await post(booted, `tasks/${path(`${REMOTE}#1`)}/start`));

		const [started] = effectsOf(booted, 'worker_start');

		expect(started && routeEffect(started)).toMatchObject({
			kind: 'remote',
			machine: 'vm1',
			effect: { ref: 'store/main#1' },
		});
	});

	it('run a tool → a task on that workstream', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, 'tools/review/run', { workstream: CHAT }));
		expect(crewCommands(booted)).toContainEqual({
			type: 'task_add',
			ref: CHAT,
			title: 'Review',
			body: 'Review the diff.',
		});
	});

	it('run a tool in the main session → its prompt is sent there; an inactive one is activated too', async () => {
		const booted = boot();

		await expectAccepted(
			await post(booted, 'tools/review/run', { workstream: REF, where: 'main' }),
		);
		expect(effectsOf(booted, 'worker_send')).toContainEqual(
			expect.objectContaining({ ref: REF, text: 'Review the diff.' }),
		);
		expect(crewCommands(booted).map((command) => command.type)).not.toContain('task_add');

		const response = await post(booted, 'tools/review/run', { workstream: CHAT, where: 'main' });

		expect(response.status).toBe(202);
		expect(await response.json()).toMatchObject({ queued: true });
		expect(booted.store.state.active).toContain(CHAT);
		expect(booted.store.state.sessions[CHAT]?.queue.map((queued) => queued.text)).toEqual([
			'Review the diff.',
		]);
	});

	it('run a tool in a session with an ask open → queued behind it, never its answer', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1', REF) });
		const response = await post(booted, 'tools/review/run', { workstream: REF, where: 'main' });

		expect(await response.json()).toMatchObject({ queued: true });
		expect(booted.store.state.asks.map((ask) => ask.id)).toEqual(['ask-1']);
		expect(booted.store.state.sessions[REF]?.queue.map((queued) => queued.text)).toEqual([
			'Review the diff.',
		]);
	});

	it('a tool added, changed and removed → the crew commands', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, 'tools', { name: 'Seed', prompt: 'Seed the data.' }));
		await expectAccepted(
			await post(booted, 'tools/review', { name: 'review', prompt: 'Review it all.' }),
		);
		await expectAccepted(await call({ booted, route: 'tools/review', method: 'DELETE' }));

		expect(crewCommands(booted)).toEqual([
			{ type: 'tool_add', name: 'Seed', prompt: 'Seed the data.' },
			{ type: 'tool_set', id: 'review', name: 'review', prompt: 'Review it all.' },
			{ type: 'tool_rm', id: 'review' },
		]);
	});

	it("another tool's name in any case, a name too long, or no such tool → refused", async () => {
		const booted = boot();
		const prompt = 'Do it.';

		await expectError(await post(booted, 'tools', { name: 'REVIEW', prompt }), 409, 'NAME_TAKEN');
		await expectError(
			await post(booted, 'tools', { name: 'x'.repeat(TASK_LIMITS.toolName + 1), prompt }),
			400,
			'INVALID_BODY',
		);
		await expectError(
			await post(booted, 'tools/nope', { name: 'Nope', prompt }),
			404,
			'TOOL_NOT_FOUND',
		);
		await expectError(
			await call({ booted, route: 'tools/nope', method: 'DELETE' }),
			404,
			'TOOL_NOT_FOUND',
		);
	});

	it('reopen a closed task → crew task reopen; an open one → 409', async () => {
		const booted = boot();

		await expectAccepted(await post(booted, `tasks/${path(`${REF}#2`)}/reopen`));
		expect(crewCommands(booted)).toEqual([{ type: 'task_reopen', ref: `${REF}#2` }]);
		await expectError(await post(booted, `tasks/${path(`${REF}#1`)}/reopen`), 409, 'TASK_OPEN');
	});

	it('an unknown tool or workstream → 404', async () => {
		const booted = boot();

		await expectError(
			await post(booted, 'tools/nope/run', { workstream: REF }),
			404,
			'TOOL_NOT_FOUND',
		);
		await expectError(
			await post(booted, 'tools/review/run', { workstream: 'no/where' }),
			404,
			'WORKSTREAM_NOT_FOUND',
		);
	});
});

describe('status', () => {
	const read = async (booted: Booted) =>
		statusSchema.parse(await (await call({ booted, route: 'status' })).json());

	it("this Mac's usage, and nothing to say about the machines", async () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'limits',
			limits: { fiveHour: 12, sevenDay: 40, resetsAt: null },
		});

		expect(await read(booted)).toEqual({
			usage: { fiveHour: 12, sevenDay: 40, resetsAt: null },
			notice: null,
		});
	});

	it('a notice → dismissed by its own words; another one by now stays', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'machine_notice', text: 'Could not add studio-mini.' });
		const { notice } = await read(booted);

		expect(notice).toBe('Could not add studio-mini.');
		await expectError(
			await post(booted, 'status/notice/dismiss', { notice: 'an older one' }),
			409,
			'NOTICE_CHANGED',
		);
		await expectAccepted(await post(booted, 'status/notice/dismiss', { notice }));
		expect((await read(booted)).notice).toBeNull();
	});
});

describe('dev servers', () => {
	it('fix on an inactive workstream → 202 queued, and it is activated so its start sends the prompt', async () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'dev_servers',
			ref: CHAT,
			servers: [{ name: 'api', port: 4100, url: null, state: 'died', detail: 'exit 1' }],
			isSettled: true,
		});

		const response = await post(booted, `workstreams/${path(CHAT)}/servers/api/fix`);

		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({ ok: true, queued: true });
		expect(booted.store.state.active).toContain(CHAT);
		expect(effectsOf(booted, 'fix_dev')).toEqual([
			expect.objectContaining({ type: 'fix_dev', ref: CHAT, servers: ['api'] }),
		]);
	});

	it('start, stop, restart → crew dev for the workstream', async () => {
		const booted = boot();

		for (const verb of ['start', 'stop', 'restart']) {
			await expectAccepted(await post(booted, `workstreams/${path(REF)}/servers/${verb}`));
		}

		expect(effectsOf(booted, 'dev')).toEqual([
			{ type: 'dev', ref: REF, action: 'start' },
			{ type: 'dev', ref: REF, action: 'stop' },
			{ type: 'dev', ref: REF, action: 'restart' },
		]);
	});

	it("fix a died server → crew's fix prompt for it", async () => {
		const booted = boot();

		await expectAccepted(await post(booted, `workstreams/${path(REF)}/servers/api/fix`));
		expect(booted.effects).toContainEqual({ type: 'fix_dev', ref: REF, servers: ['api'] });
	});

	it('fix a running or unlisted server → 404 SERVER_NOT_FOUND', async () => {
		const booted = boot();

		await expectError(
			await post(booted, `workstreams/${path(REF)}/servers/web/fix`),
			404,
			'SERVER_NOT_FOUND',
		);
		await expectError(
			await post(booted, `workstreams/${path(REF)}/servers/db/fix`),
			404,
			'SERVER_NOT_FOUND',
		);
		expect(effectsOf(booted, 'fix_dev')).toEqual([]);
	});
});

interface EventReader {
	events: ApiEvent[];
	// Resolves once a matching event came, or the stream ended (false).
	waitFor: (match: (event: ApiEvent) => boolean) => Promise<boolean>;
	cancel: () => Promise<void>;
}

const readEvents = (response: Response): EventReader => {
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	const events: ApiEvent[] = [];
	let buffer = '';
	let isDone = false;
	let reading: Promise<void> | null = null;

	const readMore = async () => {
		const { value, done } = await reader.read();

		if (done) {
			isDone = true;

			return;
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
	};

	return {
		events,
		waitFor: async (match) => {
			while (!events.some(match)) {
				if (isDone) {
					return false;
				}

				reading ??= readMore().finally(() => {
					reading = null;
				});
				await reading;
			}

			return true;
		},
		cancel: () => reader.cancel(),
	};
};

const openEvents = async (booted: Booted, auth: Auth = 'cookie') => {
	const response = await call({ booted, route: 'events', auth });
	const reader = readEvents(response);

	await reader.waitFor((event) => event.type === 'hello');

	return { response, reader };
};

describe('events', () => {
	it('hello, then an ask opened and answered, each with its ids', async () => {
		const booted = boot();
		const { response, reader } = await openEvents(booted, 'phone-cookie');

		expect(response.headers.get('content-type')).toStartWith('text/event-stream');
		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await reader.waitFor((event) => event.type === 'ask_opened');
		await post(booted, 'asks/ask-1/answer', { kind: 'permission', decision: 'deny' });
		await reader.waitFor((event) => event.type === 'ask_answered');
		await reader.cancel();
		expect(reader.events[0]).toEqual({ type: 'hello', seq: expect.any(Number) });
		expect(reader.events).toContainEqual({ type: 'ask_opened', askId: 'ask-1', ref: REF });
		expect(reader.events).toContainEqual({ type: 'session_changed', ref: REF });
		expect(reader.events).toContainEqual({ type: 'ask_answered', askId: 'ask-1', ref: REF });
	});

	it('50 text deltas → one session_changed; an ask opened and closed in one flush → both, in order', async () => {
		const booted = boot();

		await post(booted, sessionPath(REF, 'send'), { text: 'go' });

		const { reader } = await openEvents(booted);

		for (let index = 0; index < 50; index++) {
			booted.store.dispatch({ type: 'text_delta', ref: REF, text: 'x' });
		}

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		booted.store.dispatch({ type: 'ask_closed', askId: 'ask-1' });
		await reader.waitFor((event) => event.type === 'ask_answered');
		await reader.cancel();

		const types = reader.events.map((event) => event.type);

		expect(types.filter((type) => type === 'session_changed')).toHaveLength(1);
		expect(types.indexOf('ask_opened')).toBeLessThan(types.indexOf('ask_answered'));
	});

	it('events from before a stream opened are not sent to it, though still unsent', async () => {
		// A long gather: the tool's event is still waiting when the second stream says hello.
		const booted = boot({ flushMs: 300 });
		const first = await openEvents(booted);

		booted.store.dispatch({ type: 'tools', tools: [] });

		const second = await openEvents(booted);

		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		await second.reader.waitFor((event) => event.type === 'ask_opened');
		await first.reader.waitFor((event) => event.type === 'ask_opened');
		await first.reader.cancel();
		await second.reader.cancel();
		expect(first.reader.events).toContainEqual({ type: 'tool_changed', id: 'review' });
		expect(second.reader.events).not.toContainEqual({ type: 'tool_changed', id: 'review' });
	});

	it("a removed phone's stream ends at the next heartbeat", async () => {
		const booted = boot({ heartbeatMs: 20 });
		const { reader } = await openEvents(booted, 'phone-bearer');

		booted.phones.clear();

		expect(await reader.waitFor(() => false)).toBe(false);
		expect(gateway?.countApiStreams()).toBe(0);
	});

	it('a client closing its stream → the count back to 0', async () => {
		const booted = boot();
		const { reader } = await openEvents(booted);

		expect(gateway?.countApiStreams()).toBe(1);
		await reader.cancel();
		await until(() => gateway?.countApiStreams() === 0);
		expect(gateway?.countApiStreams()).toBe(0);
	});

	it("a removed phone's stream ends with the phone sweep, before any heartbeat", async () => {
		const booted = boot({ phoneSweepMs: 20 });
		const { reader } = await openEvents(booted, 'phone-bearer');

		booted.phones.clear();

		expect(await reader.waitFor(() => false)).toBe(false);
	});

	it("past one caller's cap with its streams alive → 503, none ended; another caller's still opens", async () => {
		const booted = boot({ maxStreamsPerCaller: 1, heartbeatMs: 20 });
		const first = await openEvents(booted);

		// Past a heartbeat: a stream read to the end stays alive however long it has been open.
		await Bun.sleep(60);
		await expectError(await call({ booted, route: 'events' }), 503, 'UNAVAILABLE');

		const phone = await openEvents(booted, 'phone-bearer');

		expect(gateway?.countApiStreams()).toBe(2);
		booted.store.dispatch({ type: 'ask_opened', ask: permissionAsk('ask-1') });
		expect(await first.reader.waitFor((event) => event.type === 'ask_opened')).toBe(true);
		expect(await phone.reader.waitFor((event) => event.type === 'ask_opened')).toBe(true);
		await first.reader.cancel();
		await phone.reader.cancel();
	});

	it('past the cap → 503 UNAVAILABLE', async () => {
		const booted = boot({ maxStreams: 1 });
		const { reader } = await openEvents(booted);

		await expectError(await call({ booted, route: 'events' }), 503, 'UNAVAILABLE');
		await reader.cancel();
	});

	it('stop → every stream ends', async () => {
		const booted = boot();
		const { reader } = await openEvents(booted);

		const stopped = gateway!;

		gateway = null;
		stopped.stop();
		expect(stopped.countApiStreams()).toBe(0);
		// Ended by the server: done, or the socket closed under it.
		expect(await reader.waitFor(() => false).catch(() => false)).toBe(false);
		expect(booted.store.state.seq).toBeGreaterThan(0);
	});
});

describe("a remote's setup session", () => {
	const REMOTE_SETUP = 'vm1:setup';

	// As an earlier release left it: listed, running, and asking.
	const bootWithSetup = () => {
		const booted = boot();

		booted.store.dispatch({
			type: 'worktrees',
			worktrees: [
				{ ...worktree('setup'), isPinned: true },
				worktree(REF),
				worktree(REMOTE),
				{ ...worktree(REMOTE_SETUP), isPinned: true },
			],
		});
		booted.store.dispatch({
			type: 'ask_opened',
			ask: { ...question('old'), ref: REMOTE_SETUP },
		});

		return booted;
	};

	it('is no session here: left out of the lists, not read, not written to, its ask not answered', async () => {
		const booted = bootWithSetup();
		const { sessions } = (await (await call({ booted, route: 'sessions' })).json()) as {
			sessions: { ref: string }[];
		};
		const { asks } = (await (await call({ booted, route: 'asks' })).json()) as { asks: unknown[] };

		expect(sessions.map((session) => session.ref)).toContain('setup');
		expect(sessions.map((session) => session.ref)).not.toContain(REMOTE_SETUP);
		expect(asks).toEqual([]);
		await expectError(
			await call({ booted, route: `sessions/${path(REMOTE_SETUP)}` }),
			404,
			'SESSION_NOT_FOUND',
		);
		await expectError(
			await post(booted, sessionPath(REMOTE_SETUP, 'send'), { text: 'hi' }),
			404,
			'SESSION_NOT_FOUND',
		);
		await expectError(
			await post(booted, 'asks/old/answer', { kind: 'question', answers: { 'Which?': 'A' } }),
			409,
			'ASK_NOT_OPEN',
		);
	});

	it('changes to it are no events; the same ones to this Mac’s are', () => {
		const changesOf = (ref: string) => {
			const { store } = bootWithSetup();
			const before = store.state;

			store.dispatch({ type: 'session_started', ref });
			store.dispatch({ type: 'ask_opened', ask: { ...question('new'), ref } });
			store.dispatch({ type: 'denied', ref, toolName: 'Bash', summary: 'rm -rf build' });
			expect(store.state.asks.some((ask) => ask.id === 'new')).toBe(true);

			return diffStates(before, store.state);
		};

		expect(changesOf(REMOTE_SETUP)).toEqual([]);
		expect(changesOf('setup').length).toBeGreaterThan(0);
	});

	it('a call blocked there → not listed, not allowed, not dismissed', async () => {
		const booted = bootWithSetup();

		booted.store.dispatch({
			type: 'denied',
			ref: REMOTE_SETUP,
			toolName: 'Bash',
			summary: 'rm -rf build',
		});
		const [denial] = booted.store.state.denials;
		const listed = denialListSchema.parse(await (await call({ booted, route: 'denials' })).json());

		expect(listed.denials).toEqual([]);

		for (const verb of ['allow', 'dismiss']) {
			const response = await post(booted, `denials/${path(denial!.id)}/${verb}`);

			await expectError(response, 404, 'DENIAL_NOT_FOUND');
		}
	});
});

describe('the Crew session', () => {
	it('activate after a crash → it starts again; never in the active set', async () => {
		const booted = boot();

		booted.store.dispatch({ type: 'session_started', ref: 'setup' });
		booted.store.dispatch({ type: 'worker_exited', ref: 'setup', error: 'killed' });
		booted.effects.length = 0;
		await expectAccepted(await post(booted, sessionPath('setup', 'activate')));

		expect(booted.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_start', ref: 'setup' }),
		);
		expect(booted.store.state.active).not.toContain('setup');
	});
});
