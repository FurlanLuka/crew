// The Voice OS tab's sessions through crew's real page server: its sign-in and origin checks, its
// sockets and its log, with the AI providers scripted.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Keys } from '../config.js';
import { COOKIE_NAME, listAllowedOrigins } from '../gateway/auth.js';
import type { Phone } from '../gateway/phones.js';
import { type Gateway, startGateway } from '../gateway/server.js';
import { configureLog } from '../log.js';
import {
	CLOSE_CODE,
	type ClientMessage,
	PROTOCOL_VERSION,
	type ServerMessage,
	serverMessageSchema,
} from '../shared/os-protocol.js';
import { Store } from '../state/store.js';
import { LIMITS } from './limits.js';
import { SPOKEN } from './session/outcome.js';
import { createOs, type Os } from './os.js';
import {
	action,
	fakeJev,
	fakeOmnio,
	manifestOf,
	mutation,
	quietHaiku,
	until,
	view,
} from './test-support.js';

configureLog({ quiet: true });

const TOKEN = 'a'.repeat(64);
const PHONE_KEY = 'k'.repeat(43);
const PHONE: Phone = { id: 'p1', name: 'Phone', keySha256: 'x', created: '2026-01-01' };
const KEYS: Keys = {
	soniox: 'soniox-key-SECRET',
	jev: 'jev-key-SECRET',
	anthropic: 'anthropic-key-SECRET',
};

const admins = action({ id: 'admins', label: 'Show me the admins', tool: 'users-table' });
const message = action({
	id: 'message',
	label: 'Message the team',
	tool: 'post-message',
	placement: 'replace',
	params: { text: { type: 'text', verbatim: true, dictate: true } },
});

let gateway: Gateway | null = null;
let sockets: WebSocket[] = [];

afterEach(() => {
	for (const socket of sockets) {
		socket.close();
	}

	sockets = [];
	gateway?.stop();
	gateway = null;
});

const boot = ({ keys = KEYS }: { keys?: Keys } = {}) => {
	const omnio = fakeOmnio();
	const notes: string[] = [];
	const phones = new Map([[PHONE_KEY, PHONE]]);
	const os: Os = createOs({
		readKeys: () => keys,
		saveNote: (note) => notes.push(note),
		providers: { jev: fakeJev('root.admins'), haiku: quietHaiku, transport: omnio.transport },
	});

	gateway = startGateway({
		store: new Store(),
		token: TOKEN,
		port: 0,
		index: new Response('<html></html>'),
		listAllowedOrigins: (port) =>
			listAllowedOrigins({ port, proxyHost: 'voice--os.10.0.0.2.nip.io', proxyPort: null }),
		onMessage: () => undefined,
		onAudio: () => undefined,
		readHealth: () => ({}),
		os,
		findPhone: (key) => phones.get(key) ?? null,
		hasPhone: (id) => [...phones.values()].some((phone) => phone.id === id),
		phoneSweepMs: 20,
	});

	const base = `localhost:${gateway.port}`;
	const origin = `http://${base}`;
	const headersFor = (key: string, from = origin) => ({
		cookie: `${COOKIE_NAME}=${key}`,
		origin: from,
	});

	const create = async (key = TOKEN): Promise<{ status: number; id: string }> => {
		const response = await fetch(`${origin}/api/v1/os/sessions`, {
			method: 'POST',
			headers: headersFor(key),
		});
		const body = (await response.json()) as { sessionId?: string };

		return { status: response.status, id: body.sessionId ?? '' };
	};

	return { os, omnio, phones, base, origin, headersFor, create };
};

type Booted = ReturnType<typeof boot>;

interface Tab {
	socket: WebSocket;
	received: ServerMessage[];
	closes: number[];
	send: (message: ClientMessage) => void;
}

/** The page's end: connects, and answers each tool the server asks it to run. */
const openTab = (
	{ base, headersFor }: Booted,
	id: string,
	headers: Record<string, string> = headersFor(TOKEN),
): Promise<Tab> =>
	new Promise((resolve, reject) => {
		const socket = new WebSocket(`ws://${base}/ws/os/${id}`, { headers } as unknown as string[]);
		const received: ServerMessage[] = [];
		const closes: number[] = [];
		const send = (sent: ClientMessage) => socket.send(JSON.stringify(sent));

		sockets.push(socket);

		socket.onmessage = (event) => {
			const parsed = serverMessageSchema.parse(JSON.parse(String(event.data)));

			received.push(parsed);

			if (parsed.type === 'run_tool') {
				send({
					type: 'tool_result',
					requestId: parsed.requestId,
					outcome: {
						ok: true,
						result:
							parsed.tool === 'post-message'
								? mutation({ status: 'done', speech: 'Sent.' })
								: view({ title: 'Admins', actions: [message] }),
					},
				});
			}
		};

		socket.onclose = (event) => closes.push(event.code);
		socket.onopen = () => resolve({ socket, received, closes, send });
		socket.onerror = () => reject(new Error('refused'));
	});

const hello: ClientMessage = {
	type: 'hello',
	protocolVersion: PROTOCOL_VERSION,
	manifest: manifestOf({ 'users-table': 'view', 'post-message': 'mutation' }, [admins]),
};

const lastView = (tab: Tab) => tab.received.findLast((m) => m.type === 'state')?.view;

const panesOf = (tab: Tab) => lastView(tab)?.groups.flatMap((group) => group.panes) ?? [];

const showAdmins = async (tab: Tab) => {
	tab.send(hello);
	tab.send({ type: 'say', text: 'show me the admins', source: 'typed' });
	await until(() => panesOf(tab).length > 0);
};

describe('the Voice OS tab through the page server', () => {
	it('signed in → a session, and typed words open a pane', async () => {
		const booted = boot();
		const { status, id } = await booted.create();
		const tab = await openTab(booted, id);

		await showAdmins(tab);

		expect(status).toBe(201);
		expect(panesOf(tab)[0]?.title).toBe('Admins');
	});

	it.each([
		['Soniox', { ...KEYS, soniox: null }],
		['Jev', { ...KEYS, jev: null }],
		['Anthropic', { ...KEYS, anthropic: null }],
	])('no %s key → no session: 403, which the page does not retry', async (_name, keys) => {
		expect((await boot({ keys }).create()).status).toBe(403);
	});

	it('the socket signed out, from another origin, with another sign-in, or unknown → refused', async () => {
		const booted = boot();
		const { id } = await booted.create();
		const { headersFor, origin } = booted;

		await expect(openTab(booted, id, { origin })).rejects.toThrow();
		await expect(openTab(booted, id, headersFor(TOKEN, 'https://evil.example'))).rejects.toThrow();
		await expect(openTab(booted, id, headersFor(PHONE_KEY))).rejects.toThrow();
		await expect(openTab(booted, 'f'.repeat(32))).rejects.toThrow();
	});

	it('an allowed origin that is not the one that made it → refused', async () => {
		const booted = boot();
		const { id } = await booted.create();
		const proxied = booted.headersFor(TOKEN, 'http://voice--os.10.0.0.2.nip.io');

		await expect(openTab(booted, id, proxied)).rejects.toThrow();
	});

	it('a phone → its own session; removed → ended for good, not reconnected', async () => {
		const booted = boot();
		const { id } = await booted.create(PHONE_KEY);
		const tab = await openTab(booted, id, booted.headersFor(PHONE_KEY));

		booted.phones.clear();
		await until(() => tab.closes.length > 0);

		expect(tab.closes).toEqual([CLOSE_CODE.ENDED]);
		expect(booted.os.hasSession(id, PHONE.id)).toBe(false);
	});

	it('a second tab on the same session → takes over, and its panes run again there', async () => {
		const booted = boot();
		const { id } = await booted.create();
		const first = await openTab(booted, id);
		await showAdmins(first);

		const second = await openTab(booted, id);
		second.send(hello);
		await until(() => panesOf(second).length > 0);
		await until(() => first.closes.length > 0);

		expect(first.closes).toEqual([CLOSE_CODE.REPLACED]);
		expect(second.received.some((m) => m.type === 'run_tool')).toBe(true);
	});

	it('a malformed frame → said, and the session goes on', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);

		tab.socket.send('{"type":"nope"}');
		await until(() => tab.received.length > 0);
		const [first] = tab.received;
		await showAdmins(tab);

		expect(first).toMatchObject({ type: 'error', code: 'MALFORMED' });
		expect(panesOf(tab)).toHaveLength(1);
	});

	it('a tool result it cannot read → that run fails at once, and the person is told', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);
		const replies: string[] = [];

		tab.socket.onmessage = (event) => {
			const sent = serverMessageSchema.parse(JSON.parse(String(event.data)));

			if (sent.type === 'run_tool') {
				tab.socket.send(
					JSON.stringify({ type: 'tool_result', requestId: sent.requestId, outcome: 'nonsense' }),
				);
			}

			if (sent.type === 'turn' && sent.reply) {
				replies.push(sent.reply);
			}
		};

		tab.send(hello);
		tab.send({ type: 'say', text: 'show me the admins', source: 'typed' });
		await until(() => replies.length > 0);

		expect(replies[0]).toContain(SPOKEN.notLoaded);
	});

	it('the page reloads with voice on → the new page is told, and can end the line', async () => {
		const booted = boot();
		const { id } = await booted.create();
		const first = await openTab(booted, id);
		const isOn = (tab: Tab) =>
			tab.received.some((m) => m.type === 'voice_status' && m.status === 'on');
		first.send(hello);
		first.send({ type: 'voice', on: true });
		await until(() => booted.omnio.sockets.length > 0);
		booted.omnio.latest().open();
		await until(() => isOn(first));
		first.socket.close();

		const second = await openTab(booted, id);
		second.send(hello);
		await until(() => isOn(second));
		second.send({ type: 'voice', on: false });
		await until(() => booted.omnio.latest().isClosed);

		expect(booted.omnio.sockets).toHaveLength(1);
	});

	it('a frame over a megabyte → the socket closes', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);

		tab.socket.send('x'.repeat(1_000_001));
		await until(() => tab.closes.length > 0);

		expect(tab.closes).toEqual([1009]);
	});

	it('past the turn budget → told to slow down; reports past theirs → dropped in silence', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);
		const limited = () =>
			tab.received.filter((m) => m.type === 'error' && m.code === 'RATE_LIMITED');

		for (let i = 0; i < LIMITS.report.capacity * 3; i++) {
			tab.send({
				type: 'report',
				panes: [{ paneId: 'p', resultId: 'r', result: view().result }],
			} as ClientMessage);
		}

		tab.socket.send('{}');
		await until(() => tab.received.some((m) => m.type === 'error' && m.code === 'MALFORMED'));
		const afterReports = limited().length;

		for (let i = 0; i <= LIMITS.turn.capacity + 1; i++) {
			tab.send({ type: 'undo' });
		}

		await until(() => limited().length > 0);

		expect(afterReports).toBe(0);
	});

	it('voice asked for again and again while it is on → it stays on', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);
		const statuses = () => tab.received.filter((m) => m.type === 'voice_status');
		tab.send(hello);

		for (let i = 0; i <= LIMITS.voice.capacity; i++) {
			tab.send({ type: 'voice', on: true });
		}

		await until(() => statuses().length > LIMITS.voice.capacity);

		expect(statuses().filter((m) => m.status === 'error')).toEqual([]);
	});

	it('voice asked for past its budget → said as voice’s own error, and no line is opened for it', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);
		tab.send(hello);

		for (let i = 0; i <= LIMITS.voice.capacity; i++) {
			tab.send({ type: 'voice', on: true });
			tab.send({ type: 'voice', on: false });
		}

		await until(() =>
			tab.received.some((m) => m.type === 'voice_status' && m.message === SPOKEN.voiceTooOften),
		);

		expect(booted.omnio.creates.length).toBeLessThanOrEqual(LIMITS.voice.capacity);
		expect(LIMITS.voice.capacity).toBeLessThanOrEqual(10);
	});

	it('the microphone → its audio reaches Omnio; the page only ever hears that voice is on', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);
		tab.send(hello);
		tab.send({ type: 'voice', on: true });
		await until(() => booted.omnio.sockets.length > 0);
		booted.omnio.latest().open();
		await until(() => tab.received.some((m) => m.type === 'voice_status' && m.status === 'on'));

		tab.socket.send(new Uint8Array([1, 2, 3, 4]));
		await until(() => booted.omnio.audio.length > 0);

		expect([...(booted.omnio.audio[0] ?? [])]).toEqual([1, 2, 3, 4]);
		expect(booted.omnio.creates[0]?.apiKey).toBe(KEYS.soniox ?? '');
		expect(JSON.stringify(tab.received)).not.toContain('SECRET');
	});

	it('news → a toast on the tab', async () => {
		const booted = boot();
		const tab = await openTab(booted, (await booted.create()).id);
		tab.send(hello);
		await until(() => lastView(tab) !== undefined);

		booted.os.announce({ id: 'n1', text: 'Store: done.', priority: 'urgent' });
		await until(() => tab.received.some((m) => m.type === 'announce'));

		expect(tab.received.find((m) => m.type === 'announce')).toMatchObject({ text: 'Store: done.' });
	});

	it('keys, session ids, dictated and spoken words → never in the log', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-os-log-'));
		const file = join(dir, 'voiceos.log');

		configureLog({ file, quiet: true });

		try {
			const booted = boot();
			const { id } = await booted.create();
			const tab = await openTab(booted, id);
			await showAdmins(tab);
			const [before] = panesOf(tab);

			tab.send({ type: 'voice', on: true });
			await until(() => booted.omnio.sockets.length > 0);
			booted.omnio.latest().open();
			await until(() => tab.received.some((m) => m.type === 'voice_status' && m.status === 'on'));
			booted.omnio.event({ type: 'user_message', text: 'spoken-SENTINEL' });
			booted.omnio.toolCall('c1', 'spoken-SENTINEL');
			// What was said loaded the pane again: a click on the old result would be refused
			await until(() => {
				const [now] = panesOf(tab);

				return now !== undefined && !now.stale && now.resultId !== before?.resultId;
			});
			const [pane] = panesOf(tab);

			tab.send({
				type: 'run_action',
				paneId: pane?.id ?? '',
				resultId: pane?.resultId ?? '',
				actionId: 'message',
			});
			await until(() => Boolean(lastView(tab)?.capture));
			tab.send({ type: 'say', text: 'typed-SENTINEL', source: 'typed' });
			booted.omnio.event({ type: 'user_message', text: 'dictated-SENTINEL' });
			await until(() => lastView(tab)?.capture?.text.includes('typed-SENTINEL') ?? false);
			tab.send({ type: 'dictation', op: 'send' });
			await until(() => tab.received.some((m) => m.type === 'turn' && m.heard === 'Send'));
			await booted.os.stop();

			const logged = readFileSync(file, 'utf8');

			expect(logged).toContain('session opened');
			expect(logged).not.toContain('SENTINEL');
			expect(logged).not.toContain('SECRET');
			expect(logged).not.toContain(id);
		} finally {
			configureLog({ quiet: true });
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
