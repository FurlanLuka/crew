// A phone's whole way: signed in with its own key, turned on over HTTP, a session that asks, the push
// service. Everything is crew's own but the push service and the clock.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { permissionAsk, worktree } from '../../test/support/reduce.js';
import { createScriptedOs } from '../../test/support/scripted-os.js';
import { type ApiPush, apiErrorSchema, pushSchema } from '../api/schema.js';
import { COOKIE_NAME, listAllowedOrigins } from '../gateway/auth.js';
import { createPhones, hashKey } from '../gateway/phones.js';
import { startGateway } from '../gateway/server.js';
import { configureLog } from '../log.js';
import { writeJsonAtomic } from '../memory/json-file.js';
import { fakeClock, tick } from '../os/test-support.js';
import type { Input } from '../shared/protocol.js';
import { Store } from '../state/store.js';
import { createPush } from './push-service.js';
import { fakePhone, fakePushService } from './test-support.js';

configureLog({ quiet: true });

const TOKEN = 'a'.repeat(64);
const KEYS = { p1: 'one-phone-key-0123456789', p2: 'two-phone-key-0123456789' };
const FRONT = 'store-front/main';
const LAN = 'http://10.0.0.5:4900';

type Who = 'main' | 'p1' | 'p2' | null;

const ends: (() => void)[] = [];

afterEach(() => {
	for (const end of ends.splice(0).reverse()) {
		end();
	}
});

const boot = ({ isWired = true } = {}) => {
	const dir = mkdtempSync(join(tmpdir(), 'crew-push-routes-'));
	const phonesFile = join(dir, 'phones.json');
	const writePhones = (ids: (keyof typeof KEYS)[]) =>
		writeJsonAtomic(phonesFile, {
			phones: ids.map((id) => ({
				id,
				name: id,
				key_sha256: hashKey(KEYS[id]).toString('hex'),
				created: '2026-12-01T10:00:00Z',
			})),
		});

	writePhones(['p1', 'p2']);

	const store = new Store();
	const clock = fakeClock();
	const service = fakePushService();
	const scripted = createScriptedOs();
	const phones = createPhones({ phonesFile, seenFile: join(dir, 'seen.json') });

	for (const input of [
		{ type: 'worktrees', worktrees: [worktree(FRONT)] },
		{ type: 'activate', ref: FRONT },
		{ type: 'session_started', ref: FRONT },
	] satisfies Input[]) {
		store.dispatch(input);
	}

	const push = createPush({
		file: join(dir, 'push.json'),
		subscribe: (listener) => store.subscribe(listener),
		readState: () => store.state,
		// Its page runs on the real clock, the notifications on the one the spec moves.
		lastLook: (phoneId) => (scripted.os.lastOnScreen(phoneId) === null ? null : clock.now()),
		hasPhone: phones.hasPhone,
		isRevoked: phones.isRevoked,
		fetch: service.fetch,
		clock,
	});
	const gateway = startGateway({
		store,
		token: TOKEN,
		port: 0,
		index: new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
		listAllowedOrigins: (port) => [
			...listAllowedOrigins({ port, proxyHost: null, proxyPort: null }),
			LAN,
		],
		readHealth: () => ({}),
		findPhone: phones.findPhone,
		hasPhone: phones.hasPhone,
		recordPhoneSeen: phones.recordSeen,
		phoneSweepMs: 10,
		os: scripted.os,
		...(isWired ? { push } : {}),
	});
	const origin = `http://localhost:${gateway.port}`;

	ends.push(
		() => rmSync(dir, { recursive: true, force: true }),
		() => push.stop(),
		() => void scripted.stop(),
		() => gateway.stop(),
	);

	const call = (
		who: Who,
		[method, route]: [string, string],
		{
			body,
			from = origin,
			isBearer = false,
		}: { body?: unknown; from?: string | null; isBearer?: boolean } = {},
	): Promise<Response> => {
		const key = who === 'main' ? TOKEN : who && KEYS[who];

		return fetch(`${origin}/api/v1/${route}`, {
			method,
			headers: {
				...(from === null ? {} : { origin: from }),
				...(!key
					? {}
					: isBearer
						? { authorization: `Bearer ${key}` }
						: { cookie: `${COOKIE_NAME}=${key}` }),
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	};

	const read = async (who: Who): Promise<ApiPush> =>
		pushSchema.parse(await (await call(who, ['GET', 'push'])).json());

	const pass = async (seconds: number) => {
		for (let second = 0; second < seconds; second += 1) {
			clock.advance(1000);
			await tick();
		}
	};

	return { store, service, scripted, origin, writePhones, call, read, pass };
};

const codeOf = async (response: Response): Promise<[number, string]> => [
	response.status,
	apiErrorSchema.parse(await response.json()).error.code,
];

const until = async (isDone: () => boolean | Promise<boolean>): Promise<void> => {
	const end = Date.now() + 3000;

	while (!(await isDone())) {
		if (Date.now() > end) {
			throw new Error('never happened');
		}

		await Bun.sleep(5);
	}
};

const phoneAt = (id: string) => fakePhone(`https://web.push.apple.com/${id}`);

describe('turned on from a phone', () => {
	it('→ a session that asks reaches that phone, readable by it alone, opening the session', async () => {
		const { store, service, call, read, pass, origin } = boot();
		const phone = phoneAt('p1');

		expect((await read('p1')).mine).toBeNull();

		const turnedOn = await call('p1', ['POST', 'push'], { body: phone.target });

		expect(turnedOn.status).toBe(200);
		expect(turnedOn.headers.get('cache-control')).toBe('no-store');
		expect(pushSchema.parse(await turnedOn.json()).mine).toEqual({
			wantsFinished: false,
			hasFailed: false,
		});

		store.dispatch({ type: 'ask_opened', ask: permissionAsk('a1', FRONT) });
		await pass(10);

		expect(service.sent.map(({ endpoint }) => endpoint)).toEqual([phone.target.endpoint]);

		const { notification } = JSON.parse(await phone.read(service.sent[0]!.body));

		expect(notification.title).toBe('store-front/main needs you');
		expect(notification.navigate).toBe(`${origin}/chat/session/store-front/main`);
	});

	it('its page on the screen → not sent; gone from it → sent', async () => {
		const { store, service, scripted, call, pass, origin } = boot();
		const { sessionId } = (await (
			await call('p1', ['POST', 'os/sessions'], { body: {} })
		).json()) as { sessionId: string };
		const socket = new WebSocket(`${origin.replace('http', 'ws')}/ws/os/${sessionId}`, {
			headers: { origin, cookie: `${COOKIE_NAME}=${KEYS.p1}` },
		} as never);
		// Listened for at once: it may open while the phone subscribes.
		const opened = new Promise((resolve) => {
			socket.onopen = resolve;
		});

		ends.push(() => socket.close());
		await call('p1', ['POST', 'push'], { body: phoneAt('p1').target });
		await opened;
		socket.send(JSON.stringify({ type: 'on_screen', on: true }));
		await until(() => scripted.os.lastOnScreen('p1') !== null);
		expect(scripted.os.lastOnScreen('p2')).toBeNull();

		store.dispatch({ type: 'ask_opened', ask: permissionAsk('a1', FRONT) });
		await pass(90);
		expect(service.sent).toHaveLength(0);

		socket.close();
		await until(() => scripted.os.lastOnScreen() === null);
		store.dispatch({ type: 'ask_closed', askId: 'a1' });
		store.dispatch({ type: 'ask_opened', ask: permissionAsk('a2', FRONT) });
		await pass(10);
		expect(service.sent).toHaveLength(1);
	});

	it('removed from crew → forgotten by itself, the other one still told', async () => {
		const { store, service, writePhones, call, read, pass } = boot();

		await call('p1', ['POST', 'push'], { body: phoneAt('p1').target });
		await call('p2', ['POST', 'push'], { body: phoneAt('p2').target });
		expect((await read('main')).phones.toSorted()).toEqual(['p1', 'p2']);

		writePhones(['p2']);
		await until(async () => (await read('main')).phones.length === 1);

		store.dispatch({ type: 'ask_opened', ask: permissionAsk('a1', FRONT) });
		await pass(10);

		expect(service.sent.map(({ endpoint }) => endpoint)).toEqual([phoneAt('p2').target.endpoint]);
		expect(await codeOf(await call('p1', ['GET', 'push']))).toEqual([401, 'UNAUTHORIZED']);
	});
});

describe('who may do what', () => {
	it('each phone only its own; which phones have them is told to the computer alone', async () => {
		const { call, read } = boot();

		await call('p1', ['POST', 'push'], { body: phoneAt('p1').target });

		expect(await read('p2')).toMatchObject({ mine: null, phones: [] });
		expect(await read('p1')).toMatchObject({ phones: [] });
		expect(await read('main')).toMatchObject({ mine: null, phones: ['p1'] });

		await call('p2', ['DELETE', 'push']);
		expect((await read('p1')).mine).not.toBeNull();
		await call('p1', ['DELETE', 'push']);
		expect((await read('p1')).mine).toBeNull();
	});

	const WRITES: [string, string, unknown][] = [
		['POST', 'push', phoneAt('p1').target],
		['POST', 'push/settings', { wantsFinished: true }],
		['POST', 'push/test', undefined],
		['DELETE', 'push', undefined],
	];

	it.each(WRITES)('%s %s → 401 signed out, 503 from the computer', async (method, route, body) => {
		const { call, read } = boot();

		expect(await codeOf(await call(null, [method, route], { body }))).toEqual([
			401,
			'UNAUTHORIZED',
		]);
		expect(await codeOf(await call('main', [method, route], { body }))).toEqual([
			503,
			'UNAVAILABLE',
		]);
		expect((await read('main')).phones).toEqual([]);
	});

	it.each<[string, string | null, boolean]>([
		['another site', 'https://evil.example', false],
		['no origin', null, false],
		['another site, the key as a bearer', 'https://evil.example', true],
		['no origin, the key as a bearer', null, true],
		['crew’s own address over plain HTTP', LAN, false],
	])('turned on from %s → 403', async (_name, from, isBearer) => {
		const { call, read } = boot();
		const body = phoneAt('p1').target;

		expect(await codeOf(await call('p1', ['POST', 'push'], { body, from, isBearer }))).toEqual([
			403,
			'ORIGIN_NOT_ALLOWED',
		]);
		expect((await read('p1')).mine).toBeNull();
		expect((await call('p1', ['POST', 'push'], { body, isBearer })).status).toBe(200);
	});

	it('an address that is no push service, keys that are none, a field too many → 400', async () => {
		const { call, read } = boot();
		const { target } = phoneAt('p1');

		for (const body of [
			{ ...target, endpoint: 'http://127.0.0.1:4900/api' },
			{ ...target, p256dh: 'AAAA' },
			{ ...target, origin: 'https://evil.example' },
		]) {
			expect(await codeOf(await call('p1', ['POST', 'push'], { body }))).toEqual([
				400,
				'INVALID_BODY',
			]);
		}

		expect((await read('p1')).mine).toBeNull();
	});
});

describe('its settings and its test', () => {
	it('finished work → kept; not turned on → 404', async () => {
		const { call, read } = boot();
		const set = () => call('p1', ['POST', 'push/settings'], { body: { wantsFinished: true } });

		expect(await codeOf(await set())).toEqual([404, 'NOT_FOUND']);
		await call('p1', ['POST', 'push'], { body: phoneAt('p1').target });
		expect((await set()).status).toBe(200);
		expect((await read('p1')).mine?.wantsFinished).toBe(true);

		// Its subscription lost, the phone says its choice along with the new one.
		await call('p1', ['DELETE', 'push']);
		await call('p1', ['POST', 'push'], { body: { ...phoneAt('p1').target, wantsFinished: true } });
		expect((await read('p1')).mine?.wantsFinished).toBe(true);
	});

	it('a test → reaches it; not through → said; again and again → told to wait', async () => {
		const { service, call } = boot();
		const test = () => call('p1', ['POST', 'push/test']);
		const phone = phoneAt('p1');

		expect(await codeOf(await test())).toEqual([404, 'NOT_FOUND']);
		await call('p1', ['POST', 'push'], { body: phone.target });
		expect((await test()).status).toBe(200);
		expect(await phone.read(service.sent[0]!.body)).toContain('notification');

		service.answers.push(500);
		expect(await (await test()).text()).toContain('It may be busy, or the computer offline');
		service.answers.push(400);
		expect(await (await test()).text()).toContain('Turn notifications off and on');

		await test();
		expect(await codeOf(await test())).toEqual([429, 'RATE_LIMITED']);
		expect(service.sent).toHaveLength(4);
	});

	it('a server without them → 503', async () => {
		const { call } = boot({ isWired: false });

		expect(await codeOf(await call('p1', ['GET', 'push']))).toEqual([503, 'UNAVAILABLE']);
	});
});
