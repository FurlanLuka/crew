import { describe, expect, it } from 'bun:test';
import type { ApiEvent, ApiTool } from '../../api/schema.js';
import { createOsClient, type OsClient } from './client.js';

class FakeSource {
	readyState = 0;
	onmessage: ((message: MessageEvent<string>) => void) | null = null;
	onerror: (() => void) | null = null;
	isClosed = false;

	constructor(readonly url: string) {}

	emit(event: ApiEvent | string): void {
		this.readyState = 1;
		this.onmessage?.({
			data: typeof event === 'string' ? event : JSON.stringify(event),
		} as MessageEvent<string>);
	}

	drop(isClosed = false): void {
		this.readyState = isClosed ? 2 : 0;
		this.onerror?.();
	}

	close(): void {
		this.isClosed = true;
	}
}

interface Harness {
	client: OsClient;
	sources: FakeSource[];
	calls: { path: string; method: string; body?: string }[];
	tools: ApiTool[];
	reply: { status: number; body: unknown } | null;
}

const settle = () => Bun.sleep(15);

const boot = (): Harness => {
	const harness: Harness = {
		client: null as never,
		sources: [],
		calls: [],
		tools: [{ id: 'review', name: 'Review', prompt: 'Review it.' }],
		reply: null,
	};

	harness.client = createOsClient({
		gatherMs: 1,
		fetchImpl: async (input, init) => {
			harness.calls.push({
				path: input,
				method: init?.method ?? 'GET',
				...(typeof init?.body === 'string' ? { body: init.body } : {}),
			});

			if (harness.reply) {
				return Response.json(harness.reply.body, { status: harness.reply.status });
			}

			return input.endsWith('/tools')
				? Response.json({ tools: harness.tools })
				: Response.json({ ok: true }, { status: 202 });
		},
		createEventSource: (url) => {
			const source = new FakeSource(url);

			harness.sources.push(source);

			return source as unknown as EventSource;
		},
	});

	return harness;
};

const reads = (harness: Harness) =>
	harness.calls.filter((call) => call.method === 'GET').map((call) => call.path);

describe('createOsClient', () => {
	it('a wanted key → read once, then again when an event names it', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want({ kind: 'tools' });
		await settle();
		expect(client.readEntry({ kind: 'tools' })).toEqual({
			status: 'ready',
			data: { tools: harness.tools },
		});

		harness.tools = [];
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		harness.sources[0]!.emit({ type: 'session_changed', ref: 'store/main' });
		await settle();

		expect(reads(harness)).toEqual(['/api/v1/tools', '/api/v1/tools']);
		expect(client.readEntry({ kind: 'tools' })?.data).toEqual({ tools: [] });
	});

	it('let go → no refetch on its event, and read again (stale) when wanted next', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		const release = client.want({ kind: 'tools' });
		await settle();
		release();
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		await settle();
		expect(reads(harness)).toHaveLength(1);

		client.want({ kind: 'tools' });
		await settle();
		expect(reads(harness)).toHaveLength(2);
	});

	it('an unchanged key wanted again → no second read', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want({ kind: 'tools' })();
		await settle();
		client.want({ kind: 'tools' });
		await settle();
		expect(reads(harness)).toHaveLength(1);
	});

	it('hello → open and everything shown read again; a drop → reconnecting, the data kept', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		expect(client.readStatus()).toBe('connecting');
		client.want({ kind: 'tools' });
		harness.sources[0]!.emit({ type: 'hello', seq: 3 });
		await settle();
		expect(client.readStatus()).toBe('open');

		harness.sources[0]!.drop();
		expect(client.readStatus()).toBe('reconnecting');
		expect(client.readEntry({ kind: 'tools' })?.status).toBe('ready');

		harness.sources[0]!.emit({ type: 'hello', seq: 9 });
		await settle();
		expect(client.readStatus()).toBe('open');
		expect(reads(harness)).toEqual(['/api/v1/tools', '/api/v1/tools', '/api/v1/tools']);
	});

	it('an event it does not know, or no JSON at all → skipped', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want({ kind: 'tools' });
		await settle();
		harness.sources[0]!.emit(JSON.stringify({ type: 'brand_new', id: 'x' }));
		harness.sources[0]!.emit('not json');
		await settle();
		expect(reads(harness)).toHaveLength(1);
	});

	it('a read refused as signed out → unauthorized, and it stays so', async () => {
		const harness = boot();
		const { client } = harness;

		harness.reply = { status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'no' } } };
		client.start();
		client.want({ kind: 'tools' });
		await settle();
		expect(client.readStatus()).toBe('unauthorized');
		expect(client.readEntry({ kind: 'tools' })).toMatchObject({
			status: 'error',
			code: 'UNAUTHORIZED',
		});
		harness.sources[0]!.emit({ type: 'hello', seq: 1 });
		expect(client.readStatus()).toBe('unauthorized');
	});

	it('an action → its JSON body, and the refusal with its code', async () => {
		const harness = boot();
		const { client } = harness;

		expect(await client.act('POST', '/sessions/a%2Fb/send', { text: 'hi' })).toEqual({
			ok: true,
			isQueued: false,
		});
		expect(harness.calls.at(-1)).toEqual({
			path: '/api/v1/sessions/a%2Fb/send',
			method: 'POST',
			body: '{"text":"hi"}',
		});

		harness.reply = { status: 202, body: { ok: true, queued: true } };
		expect(await client.act('POST', '/sessions/a%2Fb/send', { text: 'later' })).toEqual({
			ok: true,
			isQueued: true,
		});

		harness.reply = { status: 409, body: { error: { code: 'ASK_NOT_OPEN', message: 'gone' } } };
		expect(await client.act('POST', '/asks/a1/answer', { kind: 'plan', isApproved: true })).toEqual(
			{
				ok: false,
				status: 409,
				code: 'ASK_NOT_OPEN',
				message: 'gone',
			},
		);
	});

	it('a stream the browser closed → retried by the client, after a read', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		harness.sources[0]!.drop(true);
		expect(harness.sources[0]!.isClosed).toBe(true);
		await Bun.sleep(1_100);
		expect(harness.sources).toHaveLength(2);
		expect(reads(harness)).toContain('/api/v1/machines');
		client.stop();
	});
});
