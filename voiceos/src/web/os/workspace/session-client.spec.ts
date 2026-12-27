import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
	CLOSE_CODE,
	PROTOCOL_VERSION,
	type ServerMessage,
	type WorkspaceView,
} from '../../../shared/os-protocol.js';
import type { z } from 'zod';
import { defineTool } from './define-tool.js';
import { SessionClient, type Unsent } from './session-client.js';
import { ToolRuntime } from './tool-runtime.js';

/** A WebSocket stand-in the test drives: open it, close it with a code, push server frames. */
class FakeSocket {
	static all: FakeSocket[] = [];
	static readonly OPEN = 1;
	readyState = 0;
	binaryType = 'blob';
	sent: unknown[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: string }) => void) | null = null;
	onclose: ((e: { code: number; reason?: string }) => void) | null = null;

	constructor(readonly url: string) {
		FakeSocket.all.push(this);
	}

	send(data: string) {
		this.sent.push(JSON.parse(data));
	}

	/** What a browser does on close(): fires onclose, so the client's stale-socket guard is exercised. */
	close() {
		if (this.readyState === 3) {
			return;
		}

		this.readyState = 3;
		this.onclose?.({ code: 1000 });
	}

	open() {
		this.readyState = 1;
		this.onopen?.();
	}

	drop(code = 1006, reason = '') {
		this.readyState = 3;
		this.onclose?.({ code, reason });
	}

	push(message: ServerMessage) {
		this.onmessage?.({ data: JSON.stringify(message) });
	}
}

/** The page's storage, which Bun does not have. */
const fakeStorage = () => {
	const kept = new Map<string, string>();

	return {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
		clear: () => kept.clear(),
	};
};

Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage(), configurable: true });

const realWebSocket = globalThis.WebSocket;
const realFetch = globalThis.fetch;
let sessionsCreated = 0;
let probe: 'known' | 'forgotten' | 'down' = 'known';
let createReply: () => Response = () =>
	new Response(JSON.stringify({ sessionId: `${'a'.repeat(31)}${sessionsCreated}` }), {
		status: 201,
	});
/** Every backoff the client waited, in order; the wait itself resolves at once */
let delays: number[] = [];

beforeEach(() => {
	FakeSocket.all = [];
	sessionsCreated = 0;
	probe = 'known';
	delays = [];
	createReply = () =>
		new Response(JSON.stringify({ sessionId: `${'a'.repeat(31)}${sessionsCreated}` }), {
			status: 201,
		});
	localStorage.clear();
	globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);

		if (init?.method === 'POST') {
			sessionsCreated += 1;

			return createReply();
		}

		if (probe === 'down') {
			throw new TypeError('fetch failed');
		}

		return new Response('{}', {
			status: probe === 'forgotten' && url.includes('/sessions/') ? 404 : 200,
		});
	}) as typeof fetch;
});

afterEach(() => {
	globalThis.WebSocket = realWebSocket;
	globalThis.fetch = realFetch;
});

const client = ({
	isLookedAt = false,
	onUnsent = () => undefined,
}: {
	isLookedAt?: boolean;
	onUnsent?: (unsent: Unsent) => void;
} = {}) =>
	new SessionClient({
		origin: 'http://crew.test',
		onUnsent,
		isLookedAt: () => isLookedAt,
		runtime: new ToolRuntime({
			tools: [],
			roots: [],
			api: {},
		}),
		wait: async (ms) => {
			delays.push(ms);
		},
	});

const view = (overrides: Partial<WorkspaceView> = {}): WorkspaceView => ({
	groups: [],
	active: null,
	pendingLabel: null,
	pendingId: null,
	canUndo: true,
	historyDepth: 1,
	suggestions: [],
	capture: null,
	...overrides,
});

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Waits for the client's async chain (backoff, probe, create) to reach a state. */
const until = async (predicate: () => boolean, { timeoutMs = 1000 } = {}): Promise<void> => {
	const started = Date.now();

	while (!predicate()) {
		if (Date.now() - started > timeoutMs) {
			throw new Error('until: condition never held');
		}

		await tick();
	}
};

/** A few turns of the event loop: for asserting that something did NOT happen. */
const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await tick();
	}
};

const sentTypes = (socket: FakeSocket | undefined) =>
	(socket?.sent ?? []).map((m) => (m as { type: string }).type);

describe('SessionClient', () => {
	it('open → hello with the protocol version and the manifest', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		expect(FakeSocket.all[0]?.sent[0]).toMatchObject({
			type: 'hello',
			protocolVersion: PROTOCOL_VERSION,
		});
		expect(c.getSnapshot().connection).toBe('open');
	});

	it('closed with 4001 (another tab took over) → stops as "replaced", no reconnect loop', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		FakeSocket.all[0]?.drop(CLOSE_CODE.REPLACED);
		await settle();

		expect(c.getSnapshot().connection).toBe('replaced');
		expect(FakeSocket.all).toHaveLength(1);
	});

	it('closed with 4000 (protocol mismatch) → "outdated", no reconnect', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		FakeSocket.all[0]?.drop(CLOSE_CODE.OUTDATED);
		await settle();

		expect(c.getSnapshot().connection).toBe('outdated');
		expect(FakeSocket.all).toHaveLength(1);
	});

	it('never opened and the server says the session is unknown → a new session', async () => {
		probe = 'forgotten';
		const c = client();
		await c.start();

		FakeSocket.all[0]?.drop();
		await until(() => FakeSocket.all.length === 2);

		expect(sessionsCreated).toBe(2);
		expect(FakeSocket.all[1]?.url).toContain(`${'a'.repeat(31)}2`);
	});

	it('never opened because the server is down → keeps the same session id and retries', async () => {
		probe = 'down';
		const c = client();
		await c.start();

		FakeSocket.all[0]?.drop();
		await until(() => FakeSocket.all.length === 2);

		expect(sessionsCreated).toBe(1);
		expect(FakeSocket.all[1]?.url).toBe(FakeSocket.all[0]?.url);
	});

	it("an undoable toast → dropped once a newer step is recorded, so its Undo can't undo something else", async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();
		socket?.push({ type: 'state', view: view({ historyDepth: 3 }), retain: [], turnId: null });
		socket?.push({
			type: 'toast',
			id: 'n1',
			text: 'Kofi disabled',
			undoable: true,
			historyDepth: 3,
		});
		const shown = c.getSnapshot().toasts.length;

		socket?.push({ type: 'state', view: view({ historyDepth: 4 }), retain: [], turnId: null });

		expect(shown).toBe(1);
		expect(c.getSnapshot().toasts).toEqual([]);
	});

	it('a request the server rate-limits → one toast saying so, however many were refused', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();
		const refused = {
			type: 'error',
			code: 'RATE_LIMITED',
			message: 'Slow down a little.',
		} as const;

		socket?.push(refused);
		socket?.push(refused);

		expect(c.getSnapshot().toasts.map((t) => t.text)).toEqual(['Slow down a little.']);
	});

	it('an announcement → a toast with its chip, kept when a newer step is recorded; the same id never shows twice', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();
		const announce = {
			type: 'announce',
			id: 'a1',
			text: 'The checkout task is done',
			priority: 'urgent',
			openLabel: 'Open it, show me that',
		} as const;
		socket?.push(announce);
		socket?.push(announce);
		socket?.push({ type: 'state', view: view({ historyDepth: 4 }), retain: [], turnId: null });

		expect(c.getSnapshot().toasts).toEqual([
			{
				id: 'announce:a1',
				text: 'The checkout task is done',
				undoable: false,
				historyDepth: 0,
				announce: {
					announcementId: 'a1',
					priority: 'urgent',
					openLabel: 'Open it, show me that',
				},
			},
		]);
	});

	it('words a session did not take → handed to the page with that action’s args', async () => {
		const kept: unknown[] = [];
		const c = client({ onUnsent: ({ args, text }) => void kept.push({ args, text }) });
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();

		socket?.push({ type: 'unsent', args: { ref: 'store-front/main' }, text: 'run the tests' });

		expect(kept).toEqual([{ args: { ref: 'store-front/main' }, text: 'run the tests' }]);
	});

	it('newer news arrives → only its toast can still be opened', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();
		const news = (id: string) =>
			({ type: 'announce', id, text: id, priority: 'normal', openLabel: 'Open it' }) as const;

		socket?.push(news('first'));
		socket?.push(news('second'));

		expect(c.getSnapshot().toasts.map((t) => [t.id, t.announce?.openLabel])).toEqual([
			['announce:first', null],
			['announce:second', 'Open it'],
		]);
	});

	it("a toast's Open → names its announcement, never says a label for Jev to resolve", async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();

		c.openAnnounced('a1');

		expect(socket?.sent.at(-1)).toEqual({ type: 'open_announced', announcementId: 'a1' });
	});

	it("a dictation's controls → send, cancel and the edited text, each as a dictation message", async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();

		c.setDictation('The build is green.');
		c.sendDictation();
		c.cancelDictation();

		expect(socket?.sent.slice(-3)).toEqual([
			{ type: 'dictation', op: 'set', text: 'The build is green.' },
			{ type: 'dictation', op: 'send' },
			{ type: 'dictation', op: 'cancel' },
		]);
	});

	it('a chip clicked → runs its key with its stamp, never says the label for Jev to resolve', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();

		c.runSuggestion({ key: 'p3.disable', stamp: 'r4' });

		expect(socket?.sent.at(-1)).toEqual({ type: 'run_suggestion', key: 'p3.disable', stamp: 'r4' });
	});

	it('a frame with a display-only value this browser does not know → still read, shown as the default', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();

		socket?.push({
			type: 'turn',
			turnId: 't1',
			phase: 'pondering',
			heard: 'show me the admins',
			reply: '',
			via: 'gesture',
			call: '',
		} as unknown as ServerMessage);

		expect(c.getSnapshot().turn).toMatchObject({ heard: 'show me the admins' });
	});

	it('typing while disconnected → say reports it was not sent', async () => {
		const c = client();
		await c.start();

		expect(c.say('show me the admins')).toBe(false);
	});

	it.each<[string, ['typed' | 'click'] | [], string]>([
		["no source given → sent as typed: the person's own words", [], 'typed'],
		['a button standing for the words → sent as a click', ['click'], 'click'],
	])('say: %s', async (_name, source, sent) => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();

		c.say('show me the admins', ...source);

		expect(socket?.sent.at(-1)).toEqual({ type: 'say', text: 'show me the admins', source: sent });
	});

	it('a yes → carries the pending id the person saw', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];
		socket?.open();
		socket?.push({
			type: 'state',
			view: view({ pendingId: 'c7', pendingLabel: 'Disable Kofi?' }),
			retain: [],
			turnId: null,
		});

		c.confirm('yes');

		expect(socket?.sent.at(-1)).toEqual({ type: 'confirm', answer: 'yes', pendingId: 'c7' });
	});
});

describe('SessionClient: reconnects (the deploy path)', () => {
	it('opened, then dropped with 1006 → a second socket for the same id sends hello', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		FakeSocket.all[0]?.drop(1006);
		await until(() => FakeSocket.all.length === 2);
		const reconnecting = c.getSnapshot().connection;
		FakeSocket.all[1]?.open();

		expect(reconnecting).toBe('reconnecting');
		expect(FakeSocket.all[1]?.url).toBe(FakeSocket.all[0]?.url ?? '');
		expect(sentTypes(FakeSocket.all[1])[0]).toBe('hello');
		expect(sessionsCreated).toBe(1);
		expect(c.getSnapshot().connection).toBe('open');
	});

	it('opened, dropped, the next never opens and the probe says forgotten → a new session, adopted, hello', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();
		FakeSocket.all[0]?.drop();
		await until(() => FakeSocket.all.length === 2);
		probe = 'forgotten';

		FakeSocket.all[1]?.drop();
		await until(() => FakeSocket.all.length === 3);
		FakeSocket.all[2]?.open();

		expect(sessionsCreated).toBe(2);
		expect(FakeSocket.all[2]?.url).toContain(`${'a'.repeat(31)}2`);
		expect(localStorage.getItem('voiceos.os.session')).toBe(`${'a'.repeat(31)}2`);
		expect(sentTypes(FakeSocket.all[2])[0]).toBe('hello');
	});

	it('a successful open in between → the backoff starts over', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();
		FakeSocket.all[0]?.drop();
		await until(() => FakeSocket.all.length === 2);
		FakeSocket.all[1]?.drop();
		await until(() => FakeSocket.all.length === 3);
		FakeSocket.all[2]?.open();

		FakeSocket.all[2]?.drop();
		await until(() => FakeSocket.all.length === 4);

		expect(delays).toEqual([300, 600, 300]);
	});

	it('session create answers without an id → retried with backoff, never adopted', async () => {
		let replies = 0;

		createReply = () => {
			replies += 1;

			return replies === 1
				? new Response('{"nope":true}', { status: 201 })
				: new Response(JSON.stringify({ sessionId: 'b'.repeat(32) }), { status: 201 });
		};

		const c = client();

		await c.start();

		expect(delays).toEqual([300]);
		expect(FakeSocket.all[0]?.url).toContain('b'.repeat(32));
	});
});

describe('SessionClient: intents while disconnected', () => {
	it.each<[string, (c: ReturnType<typeof client>) => boolean]>([
		['a click', (c) => c.runAction('p1', 'r1', 'next')],
		['focus', (c) => c.focus('g1')],
		['close', (c) => c.close('p1')],
		['undo', (c) => c.undo()],
		['an announcement Open', (c) => c.openAnnounced('a1')],
	])('%s → reports it was not sent', async (_name, intent) => {
		const c = client();
		await c.start();

		expect(intent(c)).toBe(false);
	});

	it('connected → reports it was sent', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		expect(c.focus('g1')).toBe(true);
	});
});

describe('SessionClient: stop', () => {
	it('stopped while the session is still being made → nothing opens', async () => {
		const c = client();
		const starting = c.start();

		c.stop();
		await starting;

		expect(FakeSocket.all).toHaveLength(0);
		expect(c.getSnapshot().connection).toBe('stopped');
	});

	it('stopped → the socket closes, nothing reconnects, and start picks the same session up again', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();
		const id = localStorage.getItem('voiceos.os.session');

		c.stop();
		await settle();

		expect(c.getSnapshot().connection).toBe('stopped');
		expect(FakeSocket.all).toHaveLength(1);
		expect(delays).toEqual([]);
		expect(c.focus('g1')).toBe(false);

		await c.start();

		expect(FakeSocket.all).toHaveLength(2);
		expect(FakeSocket.all[1]?.url).toContain(id as string);
	});
});

describe('SessionClient: resets', () => {
	it('two quick resets → only the second session gets a socket', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		await Promise.all([c.reset(), c.reset()]);
		await settle();

		// The first socket's close fires onclose: the stale-socket guard keeps it from reconnecting
		expect(FakeSocket.all).toHaveLength(2);
		expect(delays).toEqual([]);
		expect(FakeSocket.all[1]?.url).toContain(`${'a'.repeat(31)}3`);
	});
});

const feed = defineTool<z.ZodObject, string[], unknown>({
	name: 'feed',
	load: async () => ['one'],
	describe: ({ data }) => ({ title: 'Feed', subtitle: `${data.length} items`, context: { data } }),
	component: () => null,
});

/** The intents that send what the panes reported first */
type Intents = Pick<SessionClient<unknown>, 'runAction' | 'runSuggestion' | 'sendDictation'>;

describe('SessionClient: reports from panes that fetch for themselves', () => {
	/** Flush waits the client is holding; the test lets them go */
	let flushes: (() => void)[] = [];

	const release = async () => {
		const due = flushes;
		flushes = [];

		for (const go of due) {
			go();
		}

		await settle();
	};

	/** A connected client showing `feed` as r1 (and more results when asked) */
	const showing = async (...resultIds: string[]) => {
		flushes = [];
		const c = new SessionClient({
			origin: 'http://crew.test',
			isLookedAt: () => false,
			runtime: new ToolRuntime({
				tools: [feed],
				roots: [],
				api: {},
			}),
			wait: (ms) =>
				// The flush wait (200 ms) is held for the test to release; backoff waits pass at once
				ms === 200
					? new Promise<void>((resolve) => {
							flushes.push(resolve);
						})
					: Promise.resolve(),
		});
		await c.start();
		const socket = FakeSocket.all.at(-1) as FakeSocket;
		socket.open();

		for (const resultId of resultIds) {
			socket.push({
				type: 'run_tool',
				requestId: `q-${resultId}`,
				turnId: null,
				resultId,
				tool: 'feed',
				args: {},
			});
		}

		await until(
			() => sentTypes(socket).filter((t) => t === 'tool_result').length === resultIds.length,
		);

		return { c, socket };
	};

	const reportsSent = (socket: FakeSocket) =>
		socket.sent.filter((m) => (m as { type: string }).type === 'report') as {
			panes: { paneId: string; resultId: string; result: { subtitle: string } }[];
		}[];

	it('three reports in a row → the pane shows each at once, the server gets one message with the last', async () => {
		const { c, socket } = await showing('r1');
		const before = c.getSnapshot().dataVersion;

		c.report('p1', 'r1', ['one', 'two']);
		c.report('p1', 'r1', ['one', 'two', 'three']);
		c.report('p1', 'r1', ['one', 'two', 'three', 'four']);

		expect(c.getSnapshot().dataVersion).toBe(before + 3);
		expect(flushes).toHaveLength(1);
		expect(reportsSent(socket)).toEqual([]);

		await release();

		expect(reportsSent(socket)).toHaveLength(1);
		expect(reportsSent(socket)[0]?.panes).toMatchObject([
			{ paneId: 'p1', resultId: 'r1', result: { subtitle: '4 items' } },
		]);
	});

	it('a report after the flush went → its own flush, a second message', async () => {
		const { c, socket } = await showing('r1');
		c.report('p1', 'r1', ['one', 'two']);
		await release();

		c.report('p1', 'r1', ['one', 'two', 'three']);
		await release();

		expect(reportsSent(socket).map((m) => m.panes[0]?.result.subtitle)).toEqual([
			'2 items',
			'3 items',
		]);
	});

	it('two panes report in the same window → one message carrying both', async () => {
		const { c, socket } = await showing('r1', 'r2');

		c.report('p1', 'r1', ['one', 'two']);
		c.report('p2', 'r2', []);
		await release();

		expect(flushes).toHaveLength(0);
		expect(reportsSent(socket)).toHaveLength(1);
		expect(reportsSent(socket)[0]?.panes.map((p) => [p.paneId, p.result.subtitle])).toEqual([
			['p1', '2 items'],
			['p2', '0 items'],
		]);
	});

	it('data that describes the same as the load did → nothing sent', async () => {
		const { c, socket } = await showing('r1');

		c.report('p1', 'r1', ['one']);
		await release();

		expect(reportsSent(socket)).toEqual([]);
	});

	it('the same data reported twice → sent once', async () => {
		const { c, socket } = await showing('r1');
		c.report('p1', 'r1', ['other']);
		await release();

		c.report('p1', 'r1', ['other']);
		await release();

		expect(reportsSent(socket)).toHaveLength(1);
	});

	it('more panes due than one message carries → a second flush takes the rest', async () => {
		const ids = Array.from({ length: 17 }, (_, i) => `r${i}`);
		const { c, socket } = await showing(...ids);

		for (const id of ids) {
			c.report(`p-${id}`, id, []);
		}

		await release();
		await release();

		expect(reportsSent(socket).map((m) => m.panes.length)).toEqual([16, 1]);
	});

	it('a report for a result that is gone → false, nothing scheduled, no re-render', async () => {
		const { c } = await showing('r1');
		const before = c.getSnapshot().dataVersion;

		expect(c.report('p9', 'r9', ['x'])).toBe(false);
		expect(flushes).toHaveLength(0);
		expect(c.getSnapshot().dataVersion).toBe(before);
	});

	it('the socket drops before the flush → nothing sent; the next report goes out on the new socket', async () => {
		const { c, socket } = await showing('r1');
		c.report('p1', 'r1', ['one', 'two']);

		socket.drop();
		await until(() => FakeSocket.all.length === 2);
		await release();
		const reopened = FakeSocket.all[1] as FakeSocket;

		expect(reportsSent(socket)).toEqual([]);
		expect(reportsSent(reopened)).toEqual([]);

		reopened.open();
		c.report('p1', 'r1', ['one', 'two']);
		await release();

		expect(reportsSent(reopened).map((m) => m.panes[0]?.result.subtitle)).toEqual(['2 items']);
	});

	it.each<[string, (c: Intents) => boolean, string]>([
		['a click', (c) => c.runAction('p1', 'r1', 'next'), 'run_action'],
		['a chip', (c) => c.runSuggestion({ key: 'k', stamp: 's' }), 'run_suggestion'],
		['a dictation sent', (c) => c.sendDictation(), 'dictation'],
	])('%s while a report waits → the report goes first, at once', async (_name, intent, type) => {
		const { c, socket } = await showing('r1');
		c.report('p1', 'r1', ['one', 'two']);

		intent(c);

		const types = sentTypes(socket).filter((t) => t === 'report' || t === type);
		expect(types).toEqual(['report', type]);

		// The held flush finds nothing left to send
		await release();
		expect(reportsSent(socket)).toHaveLength(1);
	});

	it('a yes while a report waits → the report goes first', async () => {
		const { c, socket } = await showing('r1');
		socket.push({ type: 'state', view: view({ pendingId: 'c1' }), retain: ['r1'], turnId: null });
		c.report('p1', 'r1', ['one', 'two']);

		c.confirm('yes');

		expect(sentTypes(socket).filter((t) => t === 'report' || t === 'confirm')).toEqual([
			'report',
			'confirm',
		]);
	});

	it('the server lets the result go before the flush → nothing sent for it', async () => {
		const { c, socket } = await showing('r1');
		c.report('p1', 'r1', ['one', 'two']);

		socket.push({ type: 'state', view: view(), retain: [], turnId: null });
		await release();

		expect(reportsSent(socket)).toEqual([]);
	});
});

describe('SessionClient: the tab looked at', () => {
	it('seen → said to the server, which sends news to the tab looked at last', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		c.seen();

		expect(sentTypes(FakeSocket.all[0]).at(-1)).toBe('seen');
	});
});

describe('SessionClient: on its device’s screen', () => {
	it('said as it is told, both ways', async () => {
		const c = client();
		await c.start();
		const socket = FakeSocket.all[0];

		socket?.open();
		c.sayOnScreen(true);
		c.sayOnScreen(false);

		expect(
			socket?.sent
				.map((frame) => (typeof frame === 'string' ? JSON.parse(frame) : frame))
				.filter((frame) => frame.type === 'on_screen')
				.slice(-2),
		).toEqual([
			{ type: 'on_screen', on: true },
			{ type: 'on_screen', on: false },
		]);
	});
});

describe('SessionClient: one session per browser', () => {
	it('a second client on the same storage → opens the same session, creates none', async () => {
		const first = client();
		await first.start();
		const second = client();
		await second.start();

		expect(sessionsCreated).toBe(1);
		expect(FakeSocket.all[1]?.url).toBe(FakeSocket.all[0]?.url);
	});
});

describe('SessionClient: a session the server refuses or ends', () => {
	const refusal = (status: number, body: object) => () =>
		new Response(JSON.stringify(body), { status });

	it('create answers 403 → refused with the sentence, asked once, no socket', async () => {
		createReply = refusal(403, {
			error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This address is not allowed.' },
		});
		const c = client();

		await c.start();
		await settle();

		expect(c.getSnapshot()).toMatchObject({
			connection: 'refused',
			notice: 'This address is not allowed.',
		});
		expect(sessionsCreated).toBe(1);
		expect(FakeSocket.all).toHaveLength(0);
	});

	it('create answers 503 twice, then 201 → retried with backoff, then connects', async () => {
		const replies = [
			refusal(503, { error: { code: 'UNAVAILABLE' } }),
			refusal(503, { error: { code: 'UNAVAILABLE' } }),
		];
		const created = createReply;
		createReply = () => (replies.shift() ?? created)();
		const c = client();

		await c.start();

		expect(sessionsCreated).toBe(3);
		expect(delays).toHaveLength(2);
		expect(FakeSocket.all).toHaveLength(1);
		expect(c.getSnapshot().notice).toBeNull();
	});

	it('the socket closes with ENDED → ended with the reason, the stored id dropped, no reconnect', async () => {
		const c = client();
		await c.start();
		FakeSocket.all[0]?.open();

		FakeSocket.all[0]?.drop(CLOSE_CODE.ENDED, 'This phone was removed from crew.');
		await settle();

		expect(c.getSnapshot()).toMatchObject({
			connection: 'ended',
			notice: 'This phone was removed from crew.',
		});
		expect(localStorage.getItem('voiceos.os.session')).toBeNull();
		expect(FakeSocket.all).toHaveLength(1);
		expect(sessionsCreated).toBe(1);
	});

	it('reset after a refusal that has lifted → a new session, the notice gone', async () => {
		const created = createReply;
		createReply = refusal(403, { error: { code: 'ORIGIN_NOT_ALLOWED', message: 'x' } });
		const c = client();
		await c.start();

		createReply = created;
		await c.reset();
		FakeSocket.all[0]?.open();

		expect(c.getSnapshot()).toMatchObject({ connection: 'open', notice: null });
	});
});

describe('SessionClient: voice across a drop', () => {
	const voiceSaid = (socket: FakeSocket | undefined) =>
		(socket?.sent ?? []).filter((m) => (m as { type: string }).type === 'voice');
	const status = (value: 'connecting' | 'on' | 'off' | 'error', message = ''): ServerMessage => ({
		type: 'voice_status',
		status: value,
		message,
	});
	const ON = { type: 'voice', on: true };
	const OFF = { type: 'voice', on: false };

	/** Connected, with speech and the microphone out of the way: only what is said and shown matters here. */
	const connected = async (options?: Parameters<typeof client>[0]) => {
		const c = client(options);

		Object.assign(c, {
			voice: {
				start: () => {},
				stop: () => {},
				onStatus: async () => {},
				back: async () => {},
				away: () => {},
			},
		});
		await c.start();
		FakeSocket.all[0]?.open();

		return c;
	};

	const dropAndReturn = async () => {
		const at = FakeSocket.all.length;

		FakeSocket.all.at(-1)?.drop();
		await until(() => FakeSocket.all.length > at);
		FakeSocket.all.at(-1)?.open();

		return FakeSocket.all.at(-1);
	};

	it('a short drop with voice on → shown connecting, asked for again, on once the server says so', async () => {
		const c = await connected();
		c.setVoice(true);
		FakeSocket.all[0]?.push(status('on'));

		FakeSocket.all[0]?.drop();
		const during = c.getSnapshot().voice.status;
		await until(() => FakeSocket.all.length === 2);
		FakeSocket.all[1]?.open();
		FakeSocket.all[1]?.push(status('on'));

		expect(during).toBe('connecting');
		expect(voiceSaid(FakeSocket.all[1])).toEqual([ON]);
		expect(c.getSnapshot().voice.status).toBe('on');
	});

	it('turned off while the server is out of reach → its line is ended when it comes back', async () => {
		const c = await connected();
		c.setVoice(true);
		FakeSocket.all[0]?.push(status('on'));
		FakeSocket.all[0]?.drop();
		const wasSent = c.setVoice(false);

		await until(() => FakeSocket.all.length === 2);
		FakeSocket.all[1]?.open();
		FakeSocket.all[1]?.push(status('on'));

		expect(wasSent).toBe(false);
		expect(voiceSaid(FakeSocket.all[1])).toEqual([OFF]);
		expect(c.getSnapshot().voice.status).toBe('off');
	});

	it('a page that never asked for voice hears it is on (a reload) → ends it, and says so once', async () => {
		const c = await connected();

		FakeSocket.all[0]?.push(status('connecting'));
		FakeSocket.all[0]?.push(status('on'));

		expect(voiceSaid(FakeSocket.all[0])).toEqual([OFF]);
		expect(c.getSnapshot().voice.status).toBe('off');
	});

	it('taken over by another tab, then used here → voice comes back here', async () => {
		const c = await connected();
		c.setVoice(true);
		FakeSocket.all[0]?.drop(CLOSE_CODE.REPLACED);
		const away = c.getSnapshot().voice.status;

		c.takeOver();
		FakeSocket.all[1]?.open();

		expect(away).toBe('off');
		expect(voiceSaid(FakeSocket.all[1])).toEqual([ON]);
	});

	it('voice that ended by itself → not asked for again after a drop', async () => {
		const c = await connected();
		c.setVoice(true);
		FakeSocket.all[0]?.push(status('on'));
		FakeSocket.all[0]?.push(status('off'));

		expect(voiceSaid(await dropAndReturn())).toEqual([]);
	});

	it('off and straight on again → the late "off" is the first one’s, voice stays wanted', async () => {
		const c = await connected();
		c.setVoice(true);
		FakeSocket.all[0]?.push(status('on'));
		c.setVoice(false);
		c.setVoice(true);

		for (const each of ['off', 'connecting', 'on'] as const) {
			FakeSocket.all[0]?.push(status(each));
		}

		expect(voiceSaid(FakeSocket.all[0])).toEqual([ON, OFF, ON]);
		expect(c.getSnapshot().voice.status).toBe('on');
	});

	it('an error → its sentence stays, a key’s marked as one', async () => {
		const c = await connected();
		c.setVoice(true);

		FakeSocket.all[0]?.push({ ...status('error', 'No key.'), isKeyProblem: true } as ServerMessage);

		expect(c.getSnapshot().voice).toEqual({ status: 'error', message: 'No key.', cause: 'key' });
	});

	it.each([
		['looked at → says so', true, ['hello', 'seen', 'on_screen']],
		['in the background → does not', false, ['hello']],
	])('a tab that connects, %s', async (_name, isLookedAt, expected) => {
		await connected({ isLookedAt });

		expect(sentTypes(FakeSocket.all[0])).toEqual(expected);
	});
});
