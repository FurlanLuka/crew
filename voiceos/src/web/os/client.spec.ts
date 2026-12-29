import { describe, expect, it } from 'bun:test';
import type { ApiEvent, ApiTool } from '../../api/schema.js';
import { createOsClient, type OsClient } from './client.js';

const TOOLS = { kind: 'tools' } as const;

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

type Reply = { status: number; body: unknown } | 'throw';

interface Harness {
	client: OsClient;
	sources: FakeSource[];
	calls: { path: string; method: string; body?: string }[];
	tools: ApiTool[];
	reply: Reply | null;
	// Set: the next reads wait until it is released.
	gate: Promise<void> | null;
	pending: number;
}

const ROW_MS = 40;

const boot = (): Harness => {
	const harness: Harness = {
		client: null as never,
		sources: [],
		calls: [],
		tools: [{ id: 'review', name: 'Review', prompt: 'Review it.' }],
		reply: null,
		gate: null,
		pending: 0,
	};

	harness.client = createOsClient({
		gatherMs: 0,
		rowMs: ROW_MS,
		retryDelay: () => 0,
		fetchImpl: async (input, init) => {
			harness.calls.push({
				path: input,
				method: init?.method ?? 'GET',
				...(typeof init?.body === 'string' ? { body: init.body } : {}),
			});
			harness.pending += 1;

			try {
				await harness.gate;

				if (harness.reply === 'throw') {
					throw new TypeError('Failed to fetch');
				}

				if (harness.reply) {
					return Response.json(harness.reply.body, { status: harness.reply.status });
				}

				return input.endsWith('/tools')
					? Response.json({ tools: harness.tools })
					: Response.json({ ok: true }, { status: 202 });
			} finally {
				harness.pending -= 1;
			}
		},
		createEventSource: (url) => {
			const source = new FakeSource(url);

			harness.sources.push(source);

			return source as unknown as EventSource;
		},
	});

	return harness;
};

// Every read answered and every gathered event read: nothing left on its way for a few ticks (a
// gathered event's flush is a timer).
const settled = async (harness: Harness): Promise<void> => {
	for (let quiet = 0; quiet < 3; ) {
		await Bun.sleep(1);
		quiet =
			harness.pending === 0 && harness.client.readEntry(TOOLS)?.status !== 'loading'
				? quiet + 1
				: 0;
	}
};

const reads = (harness: Harness) =>
	harness.calls.filter((call) => call.method === 'GET').map((call) => call.path);

const hold = (harness: Harness): (() => void) => {
	let release = () => undefined;

	harness.gate = new Promise<void>((resolve) => {
		release = () => {
			harness.gate = null;
			resolve();
		};
	});

	return release;
};

describe('createOsClient', () => {
	it('a wanted key → read once, then again when an event names it', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want(TOOLS);
		await settled(harness);
		expect(client.readEntry(TOOLS)).toEqual({ status: 'ready', data: { tools: harness.tools } });

		harness.tools = [];
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		harness.sources[0]!.emit({ type: 'session_changed', ref: 'store/main' });
		await settled(harness);

		expect(reads(harness)).toEqual(['/api/v1/tools', '/api/v1/tools']);
		expect(client.readEntry(TOOLS)?.data).toEqual({ tools: [] });
	});

	it('an event during a read on its way → exactly one read more, once that one is back', async () => {
		const harness = boot();
		const { client } = harness;
		const release = hold(harness);

		client.start();
		client.want(TOOLS);
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		await Bun.sleep(0);
		expect(reads(harness)).toHaveLength(1);

		release();
		await settled(harness);
		expect(reads(harness)).toHaveLength(2);
	});

	it('refresh skips a key whose read is on its way', async () => {
		const harness = boot();
		const { client } = harness;
		const release = hold(harness);

		client.want(TOOLS);
		client.refresh(TOOLS);
		client.refresh(TOOLS);
		release();
		await settled(harness);
		expect(reads(harness)).toHaveLength(1);
	});

	it('let go → no refetch on its event, and read again (stale) when wanted next', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		const release = client.want(TOOLS);

		await settled(harness);
		release();
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		await settled(harness);
		expect(reads(harness)).toHaveLength(1);

		client.want(TOOLS);
		await settled(harness);
		expect(reads(harness)).toHaveLength(2);
	});

	it('two wants and one release → still wanted: its event reads it again', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		const first = client.want(TOOLS);

		client.want(TOOLS);
		await settled(harness);
		first();
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		await settled(harness);
		expect(reads(harness)).toHaveLength(2);
	});

	it('an unchanged key wanted again → no second read', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want(TOOLS)();
		await settled(harness);
		client.want(TOOLS);
		await settled(harness);
		expect(reads(harness)).toHaveLength(1);
	});

	it('hello → open and everything shown read again; a drop → reconnecting, the data kept', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		expect(client.readStatus()).toBe('connecting');
		client.want(TOOLS);
		harness.sources[0]!.emit({ type: 'hello', seq: 3 });
		await settled(harness);
		expect(client.readStatus()).toBe('open');

		harness.sources[0]!.drop();
		expect(client.readStatus()).toBe('reconnecting');
		expect(client.readEntry(TOOLS)?.status).toBe('ready');

		harness.sources[0]!.emit({ type: 'hello', seq: 9 });
		await settled(harness);
		expect(client.readStatus()).toBe('open');
		expect(reads(harness)).toEqual(['/api/v1/tools', '/api/v1/tools', '/api/v1/tools']);
	});

	it('an event it does not know, or no JSON at all → skipped', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want(TOOLS);
		await settled(harness);
		harness.sources[0]!.emit(JSON.stringify({ type: 'brand_new', id: 'x' }));
		harness.sources[0]!.emit('not json');
		await settled(harness);
		expect(reads(harness)).toHaveLength(1);
	});

	it('a read refused as signed out → unauthorized, and it stays so', async () => {
		const harness = boot();
		const { client } = harness;

		harness.reply = { status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'no' } } };
		client.start();
		client.want(TOOLS);
		await settled(harness);
		expect(client.readStatus()).toBe('unauthorized');
		expect(client.readEntry(TOOLS)).toMatchObject({ status: 'error', code: 'UNAUTHORIZED' });
		harness.sources[0]!.emit({ type: 'hello', seq: 1 });
		expect(client.readStatus()).toBe('unauthorized');
	});

	it('a reply its schema rejects → INVALID_REPLY; no answer at all → UNREACHABLE', async () => {
		const harness = boot();
		const { client } = harness;

		harness.reply = { status: 200, body: { tools: 'not a list' } };
		client.want(TOOLS);
		await settled(harness);
		expect(client.readEntry(TOOLS)).toMatchObject({ status: 'error', code: 'INVALID_REPLY' });

		harness.reply = 'throw';
		client.refetch(TOOLS);
		await settled(harness);
		expect(client.readEntry(TOOLS)).toMatchObject({ status: 'error', code: 'UNREACHABLE' });
		expect(await client.act('POST', '/tools/review/run', { workstream: 'a/main' })).toMatchObject({
			ok: false,
			code: 'UNREACHABLE',
		});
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
		await settled(harness);
		await Bun.sleep(5);
		expect(harness.sources).toHaveLength(2);
		expect(reads(harness)).toContain('/api/v1/machines');
		client.stop();
	});

	it('stopped while a retry waits → no reconnect, and gathered events are dropped', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		client.want(TOOLS);
		await settled(harness);
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		harness.sources[0]!.drop(true);
		client.stop();
		await Bun.sleep(5);
		await settled(harness);
		expect(harness.sources).toHaveLength(1);
		expect(reads(harness)).toEqual(['/api/v1/tools']);
	});
});

describe('load', () => {
	it('a loader’s read → the data, into the same cache the cards follow, and nothing read again on want', async () => {
		const harness = boot();
		const data = await harness.client.load(TOOLS);

		expect(data.tools.map((tool) => tool.id)).toEqual(['review']);
		expect(harness.client.readEntry(TOOLS)).toEqual({ status: 'ready', data });

		const letGo = harness.client.want(TOOLS);

		expect(reads(harness)).toEqual(['/api/v1/tools']);
		letGo();
	});

	it('a read refused → the loader throws what the API said, so the pane says why', async () => {
		const harness = boot();

		harness.reply = {
			status: 404,
			body: { error: { code: 'TOOL_NOT_FOUND', message: 'There is no tool x.' } },
		};

		await expect(harness.client.load(TOOLS)).rejects.toThrow('There is no tool x.');
	});

	it('an older read landing after a newer one → the newer stays', async () => {
		const harness = boot();
		const { client } = harness;
		const old: ApiTool[] = [{ id: 'old', name: 'Old', prompt: 'old' }];
		const release = hold(harness);
		const older = client.load(TOOLS);

		await Bun.sleep(0);
		harness.gate = null;
		harness.tools = [{ id: 'new', name: 'New', prompt: 'new' }];
		await client.load(TOOLS);
		harness.tools = old;
		release();
		await older;

		expect(client.readEntry(TOOLS)?.data).toEqual({
			tools: [{ id: 'new', name: 'New', prompt: 'new' }],
		});
	});

	it('a read started before an event about its key → kept, but read again when next wanted', async () => {
		const harness = boot();
		const { client } = harness;
		const release = hold(harness);

		client.start();
		const loading = client.load(TOOLS);

		await Bun.sleep(0);
		harness.sources[0]!.emit({ type: 'tool_changed', id: 'review' });
		await Bun.sleep(1);
		release();
		await loading;

		expect(client.readEntry(TOOLS)?.status).toBe('ready');

		const letGo = client.want(TOOLS);

		await settled(harness);
		expect(reads(harness)).toEqual(['/api/v1/tools', '/api/v1/tools']);
		letGo();
	});
});

const ROW = { kind: 'session', ref: 'store/main', limit: 30 } as const;

describe('session_streamed', () => {
	it("→ the session's own read again, never the lists", async () => {
		const harness = boot();
		const { client } = harness;
		const SESSION = { kind: 'session', ref: 'store/main' } as const;

		client.start();
		client.want(TOOLS);
		client.want({ kind: 'sessions' });
		client.want(SESSION);
		await settled(harness);
		const before = reads(harness).length;

		harness.sources[0]!.emit(JSON.stringify({ type: 'session_streamed', ref: 'store/main' }));
		await settled(harness);

		expect(reads(harness).slice(before)).toEqual(['/api/v1/sessions/store%2Fmain']);
	});

	const bootRow = async () => {
		const harness = boot();
		const { client } = harness;
		const letGo = client.want(ROW);

		client.start();
		await settled(harness);
		const before = reads(harness).length;

		return {
			...harness,
			letGo,
			emit: (type: string) => harness.sources[0]!.emit(JSON.stringify({ type, ref: 'store/main' })),
			settle: () => settled(harness),
			count: () => reads(harness).length - before,
		};
	};

	it("a sidebar row's page → a steady stream is read during it, not only after", async () => {
		const row = await bootRow();
		const startedAt = Date.now();

		// Each comes well inside the wait: a wait that started over each time would never read.
		for (let sent = 0; sent < 20; sent += 1) {
			row.emit('session_streamed');
			await Bun.sleep(ROW_MS / 4);
		}

		const during = row.count();

		expect(during).toBeGreaterThan(0);
		expect(during).toBeLessThanOrEqual((Date.now() - startedAt) / ROW_MS + 1);
		row.client.stop();
	});

	it("a sidebar row's page → streamed, then changed: one read, at once", async () => {
		const row = await bootRow();

		row.emit('session_streamed');
		await row.settle();
		row.emit('session_changed');
		await row.settle();
		expect(row.count()).toBe(1);
		await Bun.sleep(ROW_MS * 2);
		await row.settle();
		expect(row.count()).toBe(1);
		row.client.stop();
	});

	it.each([
		['let go', (row: Awaited<ReturnType<typeof bootRow>>) => row.letGo()],
		['stopped', (row: Awaited<ReturnType<typeof bootRow>>) => row.client.stop()],
	] as const)("a sidebar row's page %s while it waits → no read", async (_name, leave) => {
		const row = await bootRow();

		row.emit('session_streamed');
		await row.settle();
		leave(row);
		await Bun.sleep(ROW_MS * 2);
		expect(row.count()).toBe(0);
		row.client.stop();
	});
});

describe('stop', () => {
	it('→ the next start connects afresh, not reconnecting', async () => {
		const harness = boot();
		const { client } = harness;

		client.start();
		harness.sources[0]!.emit({ type: 'hello', seq: 1 });
		await settled(harness);
		harness.sources[0]!.drop();
		expect(client.readStatus()).toBe('reconnecting');

		client.stop();
		expect(client.readStatus()).toBe('connecting');
	});
});
