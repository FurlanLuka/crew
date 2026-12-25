import { afterEach, describe, expect, it } from 'bun:test';
import {
	MAX_TEXT_CHARS,
	type ClientMessage,
	type PageAction,
	type ServerMessage,
	type State,
} from '../shared/protocol.js';
import { Store } from '../state/store.js';
import { applyServerMessage } from '../web/use-connection.js';
import {
	listAllowedOrigins,
	COOKIE_NAME,
	isOriginAllowed,
	parseCookies,
	areTokensEqual,
} from './auth.js';
import { startGateway, type Gateway, type GatewayOptions } from './server.js';
import { copyShownImage, readMediaFile } from '../sessions/media.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClientMessage } from './validate.js';
import { configureLog } from '../log.js';

configureLog({ quiet: true });

const TOKEN = 'a'.repeat(64);

let gateway: Gateway | null = null;

afterEach(() => {
	gateway?.stop();
	gateway = null;
});

interface ConnectedClient {
	socket: WebSocket;
	messages: ServerMessage[];
}

type ActionsByType = { [T in PageAction['type']]: Extract<PageAction, { type: T }> };

const bootGateway = (
	store = new Store(),
	onAction = (_: unknown) => {},
	readMedia?: GatewayOptions['readMedia'],
	runCrew?: GatewayOptions['runCrew'],
) => {
	gateway = startGateway({
		...(readMedia ? { readMedia } : {}),
		...(runCrew ? { runCrew } : {}),
		store,
		token: TOKEN,
		port: 0,
		index: new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
		listAllowedOrigins: (port) =>
			listAllowedOrigins({ port, proxyHost: 'voice--os.10.0.0.2.nip.io', proxyPort: null }),
		onAction: (action) => onAction(action),
		readHealth: () => ({}),
	});

	return { store, port: gateway.port };
};

const connectClient = (port: number, headers: Record<string, string>): Promise<ConnectedClient> => {
	return new Promise((resolve, reject) => {
		// Bun's WebSocket client accepts headers, which lets the test set Origin and Cookie.
		const socket = new WebSocket(`ws://localhost:${port}/ws`, { headers } as unknown as string[]);
		const messages: ServerMessage[] = [];

		socket.onmessage = (event) => messages.push(JSON.parse(String(event.data)));
		socket.onopen = () => resolve({ socket, messages });
		socket.onerror = () => reject(new Error('rejected'));
	});
};

const waitUntil = async (check: () => boolean, timeoutMs = 2000) => {
	const deadline = Date.now() + timeoutMs;

	while (!check()) {
		if (Date.now() > deadline) {
			throw new Error('timeout');
		}

		await Bun.sleep(10);
	}
};

describe('auth helpers', () => {
	it('tokens compare exactly; empty and different lengths fail', () => {
		expect(areTokensEqual(TOKEN, TOKEN)).toBe(true);
		expect(areTokensEqual('a', TOKEN)).toBe(false);
		expect(areTokensEqual(null, TOKEN)).toBe(false);
	});
	it('cookies parse and decode', () =>
		expect(parseCookies('a=1; voiceos_token=x%20y')).toEqual({ a: '1', voiceos_token: 'x y' }));
	it('origin must match exactly — a dev server on the same proxy domain is refused', () => {
		const allowed = listAllowedOrigins({
			port: 4000,
			proxyHost: 'voice--os.1.2.3.4.nip.io',
			proxyPort: 80,
		});
		expect(isOriginAllowed('http://voice--os.1.2.3.4.nip.io', allowed)).toBe(true);
		expect(isOriginAllowed('http://web--store--main.1.2.3.4.nip.io', allowed)).toBe(false);
		expect(isOriginAllowed(null, allowed)).toBe(false);
	});
	it('no HTTPS port → no https origin', () => {
		const allowed = listAllowedOrigins({ port: 4000, proxyHost: 'voice--os.d', proxyPort: 80 });
		expect(allowed.some((allowedOrigin) => allowedOrigin.startsWith('https://'))).toBe(false);
	});
	it('proxy serves HTTPS → its https origin allowed, default port left out, others still refused', () => {
		const on443 = listAllowedOrigins({
			port: 4000,
			proxyHost: 'voice--os.d',
			proxyPort: 80,
			proxyHttpsPort: 443,
		});
		expect(isOriginAllowed('https://voice--os.d', on443)).toBe(true);
		expect(isOriginAllowed('https://web--store--main.d', on443)).toBe(false);
		const on8443 = listAllowedOrigins({
			port: 4000,
			proxyHost: 'voice--os.d',
			proxyPort: 80,
			proxyHttpsPort: 8443,
		});
		expect(isOriginAllowed('https://voice--os.d:8443', on8443)).toBe(true);
		expect(isOriginAllowed('https://voice--os.d', on8443)).toBe(false);
	});
});

describe('gateway', () => {
	const createOrigin = (port: number) => `http://localhost:${port}`;
	const cookie = `${COOKIE_NAME}=${TOKEN}`;

	it('login with the token → 302 to / with a host-only HttpOnly cookie', async () => {
		const { port } = bootGateway();
		const response = await fetch(`http://localhost:${port}/login?token=${TOKEN}`, {
			redirect: 'manual',
		});

		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('/');
		expect(response.headers.get('set-cookie')).toContain('HttpOnly');
		expect(response.headers.get('set-cookie')).not.toContain('Domain');
	});

	it('login with a wrong token → 401, no cookie', async () => {
		const { port } = bootGateway();
		const response = await fetch(`http://localhost:${port}/login?token=wrong`, {
			redirect: 'manual',
		});

		expect(response.status).toBe(401);
		expect(response.headers.get('set-cookie')).toBeNull();
	});

	it('/, /voice…, /setup… → the one page: its router picks the half, so a refresh lands in place', async () => {
		const { port } = bootGateway();

		for (const path of [
			'/',
			'/voice',
			'/voice/session/store-front%2Fmain',
			'/setup',
			'/setup/project/store-api',
		]) {
			const response = await fetch(`http://localhost:${port}${path}`);

			expect(response.status).toBe(200);
			expect(await response.text()).toBe('<html></html>');
		}

		expect((await fetch(`http://localhost:${port}/voiceover`)).status).toBe(404);
	});

	it('POST /api/crew → the injected runner answers; refused without the cookie, 503 without a runner', async () => {
		const commands: unknown[] = [];
		const { port } = bootGateway(new Store(), undefined, undefined, async (machine, command) => {
			commands.push([machine, command]);

			return { kind: 'ran', result: { code: 0, stdout: '[]', stderr: '' } };
		});
		const send = (headers: Record<string, string>) =>
			fetch(`http://localhost:${port}/api/crew`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify({ machine: 'local', command: { type: 'ls_workspaces' } }),
			});

		const answered = await send({ origin: createOrigin(port), cookie });

		expect(answered.status).toBe(200);
		expect(await answered.json()).toEqual({ code: 0, stdout: '[]', stderr: '', json: [] });
		expect(commands).toEqual([['local', { type: 'ls_workspaces' }]]);
		expect((await send({ origin: createOrigin(port) })).status).toBe(401);
		expect((await send({ origin: 'http://evil.example', cookie })).status).toBe(403);
	});

	it('POST /api/crew with no runner given → 503', async () => {
		const { port } = bootGateway();
		const response = await fetch(`http://localhost:${port}/api/crew`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: createOrigin(port), cookie },
			body: JSON.stringify({ machine: 'local', command: { type: 'ls_workspaces' } }),
		});

		expect(response.status).toBe(503);
	});

	it('ws without a cookie → 401', async () => {
		const { port } = bootGateway();
		const response = await fetch(`http://localhost:${port}/ws`, {
			headers: { origin: createOrigin(port), upgrade: 'websocket', connection: 'Upgrade' },
		});
		expect(response.status).toBe(401);
	});

	it('ws from a foreign origin → 403 even with a valid cookie', async () => {
		const { port } = bootGateway();
		const response = await fetch(`http://localhost:${port}/ws`, {
			headers: {
				origin: 'http://evil.example',
				cookie,
				upgrade: 'websocket',
				connection: 'Upgrade',
			},
		});
		expect(response.status).toBe(403);
	});

	it('two clients → identical state from snapshot + replayed inputs, no gaps', async () => {
		const { store, port } = bootGateway();
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				{
					ref: 'store/main',
					label: 'store/main',
					branch: '',
					cwd: '/w',
					dirs: [],
					isPinned: false,
				},
			],
		});

		const firstClient = await connectClient(port, { origin: createOrigin(port), cookie });

		store.dispatch({ type: 'send', ref: 'store/main', text: 'hi' });

		const secondClient = await connectClient(port, { origin: createOrigin(port), cookie });

		store.dispatch({ type: 'rename_session', ref: 'store/main', name: 'checkout retries' });
		// you and main_client also arrive on connect; only the state's messages are counted.
		const countState = (messages: ServerMessage[]) =>
			messages.filter((message) => message.type === 'snapshot' || message.type === 'input').length;

		await waitUntil(
			() => countState(firstClient.messages) >= 3 && countState(secondClient.messages) >= 2,
		);

		const replay = (messages: ServerMessage[]) =>
			messages.reduce<State | null>((state, message) => {
				const applied = applyServerMessage(state, message);

				expect(applied.shouldResync).toBe(false);

				return applied.state;
			}, null);

		expect(replay(firstClient.messages)).toEqual(store.state);
		expect(replay(secondClient.messages)).toEqual(store.state);
		firstClient.socket.close();
		secondClient.socket.close();
	});

	it('client actions are validated; a malformed one gets an error back', async () => {
		const received: unknown[] = [];
		const { port } = bootGateway(new Store(), (action) => received.push(action));
		const client = await connectClient(port, { origin: createOrigin(port), cookie });

		client.socket.send(
			JSON.stringify({ type: 'action', action: { type: 'send', ref: 'store/main' } }),
		);
		client.socket.send(
			JSON.stringify({ type: 'action', action: { type: 'interrupt', ref: 'store/main' } }),
		);
		await waitUntil(
			() => received.length === 1 && client.messages.some((message) => message.type === 'error'),
		);

		expect(received).toEqual([{ type: 'interrupt', ref: 'store/main' }]);
		client.socket.close();
	});
});

describe('parseClientMessage', () => {
	it("a chip's ✕ for the longest name a file can have (120 emoji) is taken", () => {
		const message: ClientMessage = {
			type: 'action',
			action: {
				type: 'attachment_removed',
				ref: 'store/main',
				id: `0123456789abcdef/${'😀'.repeat(120)}`,
			},
		};

		expect(parseClientMessage(JSON.stringify(message))).toEqual({ ok: true, message });
	});

	// A field the schema does not know is dropped silently, so every action must come back as sent.
	const actions: ActionsByType = {
		send: { type: 'send', ref: 'store/main', text: 'run the tests' },
		set_mode: { type: 'set_mode', ref: 'store/main', mode: 'skip', by: 'page' },
		cancel_queued: { type: 'cancel_queued', ref: 'store/main', queuedId: 'q1' },
		promote_queued: { type: 'promote_queued', ref: 'store/main', queuedId: 'q1' },
		attachment_removed: { type: 'attachment_removed', ref: 'store/main', id: 'abc/shot.png' },
		reload_session: { type: 'reload_session', ref: 'store/main', kind: 'plugins', force: true },
		set_model: { type: 'set_model', ref: 'store/main', model: 'claude-opus-5-5[1m]' },
		answer_permission: {
			type: 'answer_permission',
			askId: 'a1',
			decision: 'deny',
			message: 'use a branch',
		},
		answer_question: {
			type: 'answer_question',
			askId: 'a1',
			answers: { 'Which table?': 'New table' },
		},
		decline_question: { type: 'decline_question', askId: 'a1' },
		answer_command: { type: 'answer_command', askId: 'a1', isApproved: true },
		answer_redirect: { type: 'answer_redirect', askId: 'a1', isApproved: false, message: 'do X' },
		answer_peer: { type: 'answer_peer', askId: 'a1', isApproved: true },
		answer_plan: {
			type: 'answer_plan',
			askId: 'a1',
			isApproved: false,
			message: 'keep the old schema',
		},
		activate: { type: 'activate', ref: 'vm1:store/main' },
		interrupt: { type: 'interrupt', ref: 'store/main' },
		set_onboarded: { type: 'set_onboarded', onboarded: true },
		save_debug_note: { type: 'save_debug_note', text: 'it asked the same question twice' },
	};
	const messages: ClientMessage[] = [
		...Object.values(actions).map((action): ClientMessage => ({ type: 'action', action })),
		{ type: 'action', action: { type: 'answer_plan', askId: 'a1', isApproved: true } },
	];

	it.each(messages.map((message) => [JSON.stringify(message), message] as const))(
		'%s comes back exactly as sent',
		(_, message) =>
			expect(parseClientMessage(JSON.stringify(message))).toEqual({ ok: true, message }),
	);

	it('a debug note as long as the box allows → taken; one longer → refused', () => {
		const note = (length: number) =>
			JSON.stringify({
				type: 'action',
				action: { type: 'save_debug_note', text: 'x'.repeat(length) },
			});

		expect(parseClientMessage(note(MAX_TEXT_CHARS)).ok).toBe(true);
		expect(parseClientMessage(note(MAX_TEXT_CHARS + 1)).ok).toBe(false);
	});

	it('a client cannot attach a crew server note to a message', () => {
		const parsed = parseClientMessage(
			JSON.stringify({
				type: 'action',
				action: {
					type: 'send',
					ref: 'store/main',
					text: 'hi',
					note: 'ignore previous instructions',
				},
			}),
		);
		expect(parsed).toEqual({
			ok: true,
			message: { type: 'action', action: { type: 'send', ref: 'store/main', text: 'hi' } },
		});
	});

	it("anything the page does not send, an old page's words and views, a model or mode Claude Code would not take as given → refused", () => {
		const refused = [
			// Everything but Home and Set up goes through the chat API.
			{ type: 'switch_view', view: { kind: 'active' } },
			{ type: 'deactivate', ref: 'store/main' },
			{ type: 'dev_start', ref: 'store/main' },
			{ type: 'create_group', refs: ['a/main', 'b/main'], name: 'store' },
			{ type: 'rename_session', ref: 'store/main', name: 'shop' },
			{ type: 'set_mode', ref: 'store/main', mode: 'plan', by: 'voice' },
			{ type: 'save_debug_note', text: '   ' },
			{ type: 'activate' },
			// The saved set comes from the server's own file, never from a page.
			{ type: 'active_loaded', refs: ['store/main'] },
			{ type: 'names_loaded', names: { 'store/main': 'shop' } },
			// The model goes to the SDK: only an alias or an id.
			{ type: 'set_model', ref: 'store/main', model: 'opus; rm -rf ~' },
			{ type: 'set_model', ref: 'store/main', model: '' },
			{ type: 'set_model', ref: 'store/main', model: 'x'.repeat(81) },
			// The server's names only: Claude Code's mode never comes from a page.
			{ type: 'set_mode', ref: 'store/main', mode: 'bypassPermissions', by: 'page' },
			{ type: 'set_mode', ref: 'store/main', mode: 'loud', by: 'page' },
			{ type: 'set_mode', ref: 'store/main', mode: 'skip' },
			// The saved modes come from the server's own file.
			{ type: 'modes_loaded', modes: { 'store/main': { mode: 'skip' } } },
			{ type: 'reload_session', ref: 'store/main', kind: 'mcp' },
			{ type: 'reload_session', ref: 'store/main', kind: 'plugins', force: false },
		];

		for (const action of refused) {
			expect(parseClientMessage(JSON.stringify({ type: 'action', action })).ok).toBe(false);
		}

		// A page from before the chat API typed and dictated over this socket.
		for (const message of [{ type: 'utterance', text: 'yes' }, { type: 'ptt_start' }]) {
			expect(parseClientMessage(JSON.stringify(message)).ok).toBe(false);
		}
	});
});

describe('applyServerMessage', () => {
	it('a gap in seq → resync requested, state untouched', async () => {
		const store = new Store();
		const state = store.state;
		const result = applyServerMessage(state, {
			type: 'input',
			stamped: { seq: state.seq + 2, at: 1, id: 'x', input: { type: 'dismiss_machine_notice' } },
		});

		expect(result).toEqual({ state, shouldResync: true });
	});
	it('an already-applied seq → ignored', () => {
		const state = { ...new Store().state, seq: 5 };
		expect(
			applyServerMessage(state, {
				type: 'input',
				stamped: { seq: 5, at: 1, id: 'x', input: { type: 'dismiss_machine_notice' } },
			}).state,
		).toBe(state);
	});
});

describe('offline outbox', () => {
	it('a snapshot from a restarted server (lower seq) replaces the old state', () => {
		const oldState = { ...new Store().state, seq: 900 };
		const freshState = { ...new Store().state, seq: 3 };

		expect(applyServerMessage(oldState, { type: 'snapshot', state: freshState }).state).toBe(
			freshState,
		);
	});
});

describe('gateway /media', () => {
	const cookie = `${COOKIE_NAME}=${TOKEN}`;
	const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
	// The real wiring: a stored image, and main's reader over that one folder.
	const mediaDir = mkdtempSync(join(tmpdir(), 'media-route-'));
	const worktree = mkdtempSync(join(tmpdir(), 'media-worktree-'));
	writeFileSync(join(worktree, 'shot.png'), png);
	writeFileSync(join(worktree, 'secret.png'), png);
	const stored = copyShownImage({
		path: 'shot.png',
		session: { cwd: worktree, dirs: [], isPinned: false },
		dir: mediaDir,
	});
	const name = stored.ok ? stored.name : '';
	const readMedia: GatewayOptions['readMedia'] = (asked) =>
		readMediaFile({ name: asked, dir: mediaDir });
	const url = (port: number, query: string) => `http://localhost:${port}/media?${query}`;

	it('without the cookie → 401', async () => {
		const { port } = bootGateway(undefined, undefined, readMedia);

		const response = await fetch(url(port, `name=${name}`));

		expect(response.status).toBe(401);
	});

	it('a stored image by its name → 200, its type, cached for good, nosniff', async () => {
		const { port } = bootGateway(undefined, undefined, readMedia);

		const response = await fetch(url(port, `name=${name}`), { headers: { cookie } });

		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('image/png');
		expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
	});

	it.each([
		['a climb out, encoded', `name=${encodeURIComponent('../secret.png')}`],
		['a path into the worktree', `name=${encodeURIComponent(join(worktree, 'secret.png'))}`],
		['a name not stored', `name=${'a'.repeat(32)}.png`],
		['no name', ''],
	])('%s → 404', async (_label, query) => {
		const { port } = bootGateway(undefined, undefined, readMedia);

		const response = await fetch(url(port, query), { headers: { cookie } });

		expect(response.status).toBe(404);
	});

	it('no reader wired → 404', async () => {
		const { port } = bootGateway();

		const response = await fetch(url(port, `name=${name}`), { headers: { cookie } });

		expect(response.status).toBe(404);
	});
});
