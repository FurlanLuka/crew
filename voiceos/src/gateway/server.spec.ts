import { afterEach, describe, expect, it } from 'bun:test';
import { Store } from '../state/store.js';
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
import { configureLog } from '../log.js';

configureLog({ quiet: true });

const TOKEN = 'a'.repeat(64);

let gateway: Gateway | null = null;

afterEach(() => {
	gateway?.stop();
	gateway = null;
});

const bootGateway = (
	store = new Store(),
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
		readHealth: () => ({}),
	});

	return { store, port: gateway.port };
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
		const { port } = bootGateway(new Store(), undefined, async (machine, command) => {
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

	describe("a tab's socket", () => {
		const upgrade = { upgrade: 'websocket', connection: 'Upgrade' };
		const connect = (port: number, headers: Record<string, string>) =>
			fetch(`http://localhost:${port}/ws/os/s1`, { headers: { ...upgrade, ...headers } });

		it('without the cookie → 401', async () => {
			const { port } = bootGateway();

			expect((await connect(port, { origin: createOrigin(port) })).status).toBe(401);
		});

		it('from a foreign origin, or with none → 403 even with a valid cookie', async () => {
			const { port } = bootGateway();

			expect((await connect(port, { origin: 'http://evil.example', cookie })).status).toBe(403);
			expect((await connect(port, { cookie })).status).toBe(403);
		});

		it('no Chat here → 404', async () => {
			const { port } = bootGateway();

			expect((await connect(port, { origin: createOrigin(port), cookie })).status).toBe(404);
		});
	});

	it("an earlier release's page on /ws → signed in, told of another server each time, so it reloads", async () => {
		const { port } = bootGateway();
		const url = `ws://localhost:${port}/ws`;
		const refused = await fetch(url.replace('ws:', 'http:'), {
			headers: { upgrade: 'websocket', connection: 'Upgrade', origin: createOrigin(port) },
		});
		const readServerId = () =>
			new Promise<string>((resolve, reject) => {
				const socket = new WebSocket(url, {
					headers: { origin: createOrigin(port), cookie },
				} as never);

				socket.onmessage = (event) => {
					const { type, serverId } = JSON.parse(String(event.data));

					expect(type).toBe('snapshot');
					resolve(serverId);
				};

				socket.onerror = reject;
			});

		expect(refused.status).toBe(401);
		expect(await readServerId()).not.toBe(await readServerId());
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
		const { port } = bootGateway(undefined, readMedia);

		const response = await fetch(url(port, `name=${name}`));

		expect(response.status).toBe(401);
	});

	it('a stored image by its name → 200, its type, cached for good, nosniff', async () => {
		const { port } = bootGateway(undefined, readMedia);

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
		const { port } = bootGateway(undefined, readMedia);

		const response = await fetch(url(port, query), { headers: { cookie } });

		expect(response.status).toBe(404);
	});

	it('no reader wired → 404', async () => {
		const { port } = bootGateway();

		const response = await fetch(url(port, `name=${name}`), { headers: { cookie } });

		expect(response.status).toBe(404);
	});
});
