import { afterEach, describe, expect, it } from 'bun:test';
import { until } from '../test-support.js';
import { createInteraction, openOmnioSocket } from './omnio-socket.js';

const servers: Bun.Server<undefined>[] = [];

afterEach(() => {
	for (const server of servers.splice(0)) {
		server.stop(true);
	}
});

/** A voice service that keeps who came in and what they sent, and echoes text back. */
const serve = (upgradeDelayMs = 0) => {
	const seen = { authorization: '', frames: [] as (string | number[])[], closed: 0 };
	const server = Bun.serve({
		port: 0,
		fetch: async (request, self) => {
			seen.authorization = request.headers.get('authorization') ?? '';
			await Bun.sleep(upgradeDelayMs);

			return self.upgrade(request) ? undefined : new Response('no', { status: 400 });
		},
		websocket: {
			message: (socket, data) => {
				seen.frames.push(typeof data === 'string' ? data : [...data]);

				if (typeof data === 'string') {
					socket.send(data);
				}
			},
			close: () => {
				seen.closed += 1;
			},
		},
	});

	servers.push(server);

	return { seen, url: `ws://127.0.0.1:${server.port}` };
};

const listen = () => {
	const heard: string[] = [];

	return {
		heard,
		events: {
			onOpen: () => void heard.push('open'),
			onMessage: (data: string) => void heard.push(data),
			onError: () => void heard.push('error'),
			onClose: () => void heard.push('close'),
		},
	};
};

describe('createInteraction', () => {
	const answered = (value: unknown, status = 200) =>
		createInteraction('k', '{}', (async () =>
			Response.json(value, { status })) as unknown as typeof fetch);
	const made = { ws_url: 'wss://x', temp_api_key: 't', interaction_id: 'i' };

	it('made → where to connect', async () => expect(await answered(made)).toEqual(made));

	it.each([401, 403])('%d → the key was refused', async (status) => {
		await expect(answered({}, status)).rejects.toMatchObject({
			provider: 'Soniox',
			problem: 'refused',
		});
	});

	it('another failure, or an answer without its address → an error, not about the key', async () => {
		await expect(answered({}, 503)).rejects.toThrow('answered 503');
		await expect(answered({ ...made, ws_url: 1 })).rejects.toThrow();
	});
});

describe('openOmnioSocket', () => {
	it('nobody answers the handshake → failed and closed once, in time', async () => {
		const { url } = serve(200);
		const { heard, events } = listen();

		openOmnioSocket({ ws_url: url, temp_api_key: 'temp', interaction_id: 'i1' }, events, 20);

		await Bun.sleep(250);

		expect(heard).toEqual(['error', 'close']);
	});

	it('opens with the temporary key as a bearer; what was sent early goes first, in order', async () => {
		const { seen, url } = serve();
		const { heard, events } = listen();
		const socket = openOmnioSocket(
			{ ws_url: url, temp_api_key: 'tmp-key', interaction_id: 'i' },
			events,
		);

		socket.send('{"n":1}');
		socket.send(new Uint8Array([7, 8]));
		await until(() => heard.length === 2);
		await socket.close();

		expect(seen.authorization).toBe('Bearer tmp-key');
		expect(seen.frames).toEqual(['{"n":1}', [7, 8]]);
		expect(heard).toEqual(['open', '{"n":1}', 'close']);
	});

	it('closed while still connecting → it opens, ends at once, and close waits for that', async () => {
		const { seen, url } = serve(30);
		const { heard, events } = listen();
		const socket = openOmnioSocket(
			{ ws_url: url, temp_api_key: 'tmp-key', interaction_id: 'i' },
			events,
		);

		await socket.close();
		await until(() => seen.closed === 1);

		expect(heard).toEqual(['close']);
	});

	it('nobody answers → an error, and it ends', async () => {
		const { heard, events } = listen();
		const socket = openOmnioSocket(
			{ ws_url: 'ws://127.0.0.1:1', temp_api_key: 'tmp-key', interaction_id: 'i' },
			events,
		);

		await socket.close();

		expect(heard).toContain('close');
	});
});
