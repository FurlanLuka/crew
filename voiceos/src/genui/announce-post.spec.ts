import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import {
	createAnnouncePoster,
	type GenuiNews,
	SESSION_TTL_MS,
	readVerdict,
	toAnnounceBody,
} from './announce-post.js';

const dir = mkdtempSync(join(tmpdir(), 'voiceos-genui-post-'));
const logFile = join(dir, 'voiceos.log');

afterAll(() => {
	configureLog({ quiet: true });
	rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
	rmSync(logFile, { force: true });
	configureLog({ file: logFile, quiet: true });
});

const NEWS: GenuiNews = {
	id: 'turn:store-front/main:t1',
	text: 'Store front asks: push it now?',
	priority: 'urgent',
	open: { tool: 'session', args: { ref: 'store-front/main' } },
};

interface Call {
	url: string;
	auth: string | null;
	body: unknown;
}

// A session server that answers each post from a list, in order; the last answer repeats.
const fakeServer = (answers: { status: number; retryAfter?: string }[]) => {
	const calls: Call[] = [];

	const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
		calls.push({
			url,
			auth: new Headers(init.headers).get('authorization'),
			body: JSON.parse(String(init.body)),
		});
		const answer = answers[Math.min(calls.length - 1, answers.length - 1)] ?? { status: 202 };

		return new Response(null, {
			status: answer.status,
			headers: answer.retryAfter ? { 'retry-after': answer.retryAfter } : {},
		});
	};

	return { calls, fetchImpl };
};

const readLog = (): string[] => {
	try {
		return readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
	} catch {
		return [];
	}
};

describe('readVerdict', () => {
	it('202 or 200 → sent', () => {
		expect(readVerdict(202, null)).toEqual({ kind: 'sent' });
		expect(readVerdict(200, null)).toEqual({ kind: 'sent' });
	});
	it('404 → gone', () => expect(readVerdict(404, null)).toEqual({ kind: 'gone' }));
	it('429 with Retry-After → retry after it', () =>
		expect(readVerdict(429, '3')).toEqual({ kind: 'retry', afterMs: 3000 }));
	it('429 without a readable Retry-After → retry after 5 s', () =>
		expect(readVerdict(429, 'soon')).toEqual({ kind: 'retry', afterMs: 5000 }));
	it('429 asking for ten minutes → a minute at most', () =>
		expect(readVerdict(429, '600')).toEqual({ kind: 'retry', afterMs: 60_000 }));
	it('401 or 403 → unauthorized', () => {
		expect(readVerdict(401, null)).toEqual({ kind: 'unauthorized', status: 401 });
		expect(readVerdict(403, null)).toEqual({ kind: 'unauthorized', status: 403 });
	});
	it('500 → failed', () => expect(readVerdict(500, null)).toEqual({ kind: 'failed', status: 500 }));
});

describe('toAnnounceBody', () => {
	it('a long line → cut to 300 characters, spaces folded', () => {
		const body = toAnnounceBody({ ...NEWS, text: `a  \n b ${'x'.repeat(400)}` });

		expect(body.text.length).toBe(300);
		expect(body.text.startsWith('a b x')).toBe(true);
		expect(body.text.endsWith('…')).toBe(true);
	});
	it('a long id → cut to 200 characters', () =>
		expect(toAnnounceBody({ ...NEWS, id: 'i'.repeat(250) }).id.length).toBe(200));
});

describe('createAnnouncePoster', () => {
	it('a session id and a key → one post to its announce endpoint with the server key', async () => {
		const server = fakeServer([{ status: 202 }]);
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
		expect(server.calls).toEqual([
			{
				url: 'https://gen.example/sessions/s1/announce',
				auth: 'Bearer announce-test-key',
				body: NEWS,
			},
		]);
	});

	it('no session id yet, or no key → nothing posted', async () => {
		const server = fakeServer([{ status: 202 }]);
		let key: string | null = null;
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => key,
			fetchImpl: server.fetchImpl,
		});

		expect(await poster.post(NEWS)).toBeNull();
		poster.setSession('s1');
		expect(await poster.post(NEWS)).toBeNull();
		key = 'announce-test-key';
		expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
		expect(server.calls.length).toBe(1);
	});

	it('404 → logged once, nothing more posted to that id; a new id is posted to again', async () => {
		const server = fakeServer([{ status: 404 }, { status: 404 }, { status: 202 }]);
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'gone' });
		expect(await poster.post({ ...NEWS, id: 'turn:2' })).toBeNull();
		expect(await poster.post({ ...NEWS, id: 'turn:3' })).toBeNull();
		expect(server.calls.length).toBe(1);
		expect(readLog().filter((line) => line.includes('announce refused')).length).toBe(1);

		poster.setSession('s2');
		expect(await poster.post(NEWS)).toEqual({ kind: 'gone' });
		expect(server.calls.at(-1)?.url).toBe('https://gen.example/sessions/s2/announce');
	});

	it('429 → waits its Retry-After and tries once more', async () => {
		const server = fakeServer([{ status: 429, retryAfter: '2' }, { status: 202 }]);
		const waits: number[] = [];
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
			wait: async (ms) => {
				waits.push(ms);
			},
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
		expect(waits).toEqual([2000]);
		expect(server.calls.length).toBe(2);
	});

	it('429 twice → dropped after the one retry', async () => {
		const server = fakeServer([{ status: 429, retryAfter: '1' }]);
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
			wait: async () => undefined,
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'retry', afterMs: 1000 });
		expect(server.calls.length).toBe(2);
	});

	it('isReady → only with a key and a session id that is not gone', async () => {
		const server = fakeServer([{ status: 404 }]);
		let key: string | null = null;
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => key,
			fetchImpl: server.fetchImpl,
		});

		expect(poster.isReady()).toBe(false);
		key = 'announce-test-key';
		expect(poster.isReady()).toBe(false);
		poster.setSession('s1');
		expect(poster.isReady()).toBe(true);
		await poster.post(NEWS);
		expect(poster.isReady()).toBe(false);
		poster.setSession('s2');
		expect(poster.isReady()).toBe(true);
	});

	it('429, then 404 on the retry → the session is gone, said once', async () => {
		const server = fakeServer([{ status: 429, retryAfter: '1' }, { status: 404 }]);
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
			wait: async () => undefined,
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'gone' });
		expect(await poster.post(NEWS)).toBeNull();
		expect(readLog().filter((line) => line.includes('announce refused')).length).toBe(1);
	});

	it('the key removed, or a new session posted, during the 429 wait → the retry follows them', async () => {
		const server = fakeServer([{ status: 429, retryAfter: '1' }, { status: 202 }]);
		let key: string | null = 'announce-test-key';
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => key,
			fetchImpl: server.fetchImpl,
			wait: async () => {
				poster.setSession('s2');
			},
		});

		poster.setSession('s1');
		expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
		expect(server.calls.map((call) => call.url)).toEqual([
			'https://gen.example/sessions/s1/announce',
			'https://gen.example/sessions/s2/announce',
		]);

		const dropped = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => key,
			fetchImpl: fakeServer([{ status: 429, retryAfter: '1' }]).fetchImpl,
			wait: async () => {
				key = null;
			},
		});

		dropped.setSession('s1');
		expect(await dropped.post(NEWS)).toBeNull();
	});

	it('a 404 on the retry after a new session posted during the wait → the new one is gone, the old one still open', async () => {
		const server = fakeServer([{ status: 429, retryAfter: '1' }, { status: 404 }, { status: 202 }]);
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
			wait: async () => {
				poster.setSession('s2');
			},
		});

		poster.setSession('s1');
		expect(await poster.post(NEWS)).toEqual({ kind: 'gone' });
		expect(poster.isReady()).toBe(false);

		poster.setSession('s1');
		expect(poster.isReady()).toBe(true);
		expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
	});

	it('the key and the session id → never in the log', async () => {
		const server = fakeServer([{ status: 404 }]);
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
		});

		poster.setSession('session-id-secret');
		await poster.post(NEWS);

		const log = readLog().join('\n');

		expect(log).not.toContain('announce-test-key');
		expect(log).not.toContain('session-id-secret');
		expect(log).not.toContain(NEWS.text);
	});

	it('a fetch that throws or times out → failed, status 0; the id is not gone and the next news goes', async () => {
		let calls = 0;
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: async () => {
				calls += 1;

				if (calls === 1) {
					throw new Error('network down');
				}

				if (calls === 2) {
					throw new DOMException('The operation timed out.', 'TimeoutError');
				}

				return new Response(null, { status: 202 });
			},
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'failed', status: 0 });
		expect(poster.isReady()).toBe(true);
		expect(await poster.post(NEWS)).toEqual({ kind: 'failed', status: 0 });
		expect(poster.isReady()).toBe(true);
		expect(await poster.post({ ...NEWS, id: 'turn:2' })).toEqual({ kind: 'sent' });
	});

	it('401 or 403 → said once, nothing more worded or posted until the key changes', async () => {
		for (const status of [401, 403]) {
			const server = fakeServer([{ status }, { status: 202 }]);
			let key = 'announce-old-key';
			const poster = createAnnouncePoster({
				url: 'https://gen.example',
				readKey: () => key,
				fetchImpl: server.fetchImpl,
			});

			poster.setSession('s1');

			expect(await poster.post(NEWS)).toEqual({ kind: 'unauthorized', status });
			expect(poster.isReady()).toBe(false);
			expect(await poster.post(NEWS)).toBeNull();
			expect(server.calls.length).toBe(1);

			key = 'announce-new-key';
			expect(poster.isReady()).toBe(true);
			expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
		}

		expect(readLog().filter((line) => line.includes('key is not accepted')).length).toBe(2);
	});

	it('a 401 on the retry after a key changed during the 429 wait → the new key is the refused one', async () => {
		const server = fakeServer([{ status: 429, retryAfter: '1' }, { status: 401 }]);
		let key = 'announce-old-key';
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => key,
			fetchImpl: server.fetchImpl,
			wait: async () => {
				key = 'announce-new-key';
			},
		});

		poster.setSession('s1');

		expect(await poster.post(NEWS)).toEqual({ kind: 'unauthorized', status: 401 });
		expect(server.calls.at(-1)?.auth).toBe('Bearer announce-new-key');
		expect(poster.isReady()).toBe(false);
		key = 'announce-old-key';
		expect(poster.isReady()).toBe(true);
	});

	it('a session id not posted again within its TTL → dropped; posted again → news goes to it', async () => {
		const server = fakeServer([{ status: 202 }]);
		let clock = 0;
		const poster = createAnnouncePoster({
			url: 'https://gen.example',
			readKey: () => 'announce-test-key',
			fetchImpl: server.fetchImpl,
			now: () => clock,
		});

		poster.setSession('s1');
		clock = SESSION_TTL_MS - 1;
		expect(poster.isReady()).toBe(true);
		clock = SESSION_TTL_MS;
		expect(poster.isReady()).toBe(false);
		expect(await poster.post(NEWS)).toBeNull();

		poster.setSession('s1');
		expect(await poster.post(NEWS)).toEqual({ kind: 'sent' });
		expect(server.calls.length).toBe(1);
	});
});
