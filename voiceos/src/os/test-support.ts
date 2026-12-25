import type {
	ActionSpec,
	Args,
	Manifest,
	MutationResult,
	PaneResult,
	ServerMessage,
	ToolRunResult,
} from '../shared/os-protocol.js';
import { serverMessageSchema } from '../shared/os-protocol.js';
import type { Clock } from './clock.js';
import type { HaikuClient } from './providers/haiku.js';
import type { JevClient } from './providers/jev.js';
import type { WorkspaceSession } from './session/session.js';
import type { OmnioTransport } from './voice/omnio-socket.js';

export type FakeTool = (
	args: Args,
) => ToolRunResult | Promise<ToolRunResult> | 'hang' | { error: 'LOAD_FAILED' | 'UNKNOWN_TOOL' };

export const paneResult = (overrides: Partial<PaneResult> = {}): PaneResult => ({
	title: 'Admins',
	spokenTitle: 'the admins',
	subtitle: '',
	summary: '',
	speech: 'Here.',
	size: 'wide',
	context: {},
	entities: [],
	actions: [],
	...overrides,
});

export const view = (overrides: Partial<PaneResult> = {}): ToolRunResult => ({
	kind: 'view',
	result: paneResult(overrides),
});

export const mutation = (result: MutationResult): ToolRunResult => ({ kind: 'mutation', result });

export const action = (overrides: Partial<ActionSpec> = {}): ActionSpec => ({
	id: 'open',
	label: 'Open',
	tool: 'users-table',
	placement: 'new',
	args: {},
	params: {},
	...overrides,
});

type StateMessage = Extract<ServerMessage, { type: 'state' }>;

/**
 * Stands in for the browser: answers each `run_tool` from a table of fake tools, after a tick, through the
 * session's real link. Records every message sent, in order, each checked against the protocol.
 */
export const fakeBrowser = (session: WorkspaceSession, tools: Record<string, FakeTool>) => {
	const sent: ServerMessage[] = [];
	const calls: { tool: string; args: Args }[] = [];

	session.connect((frame) => {
		const message = serverMessageSchema.parse(frame);

		sent.push(message);

		if (message.type !== 'run_tool') {
			return;
		}

		calls.push({ tool: message.tool, args: message.args });
		const tool = tools[message.tool];

		queueMicrotask(async () => {
			const out = tool ? await tool(message.args) : { error: 'LOAD_FAILED' as const };

			if (out === 'hang') {
				return;
			}

			session.link.receive({
				type: 'tool_result',
				requestId: message.requestId,
				outcome:
					'error' in out
						? { ok: false, error: { code: out.error, message: 'failed' } }
						: { ok: true, result: out },
			});
		});
	});

	const states = (): StateMessage[] => sent.filter((m) => m.type === 'state');

	return {
		sent,
		calls,
		states,
		lastView: () => states().at(-1)?.view,
		toasts: () => sent.filter((m) => m.type === 'toast'),
	};
};

export const manifestOf = (
	tools: Record<string, 'view' | 'mutation'>,
	roots: ActionSpec[] = [],
	slots: Record<string, string> = {},
): Manifest => ({
	tools: Object.entries(tools).map(([name, kind]) => ({
		name,
		kind,
		...(slots[name] ? { slot: slots[name] } : {}),
	})),
	roots,
});

/** A promise resolved by hand: lets a spec hold Jev, Haiku or a tool run at a chosen moment. */
export const deferred = <T>() => {
	let resolve: (value: T) => void = () => undefined;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});

	return { promise, resolve };
};

/** Only for asserting something did NOT happen in a while; to wait for something, use `until`. */
export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const until = async (
	predicate: () => boolean,
	{ timeoutMs = 1000 }: { timeoutMs?: number } = {},
): Promise<void> => {
	const started = Date.now();

	while (!predicate()) {
		if (Date.now() - started > timeoutMs) {
			throw new Error(`until: still false after ${timeoutMs}ms`);
		}

		await tick(1);
	}
};

export interface FakeClock extends Clock {
	/** Moves time, running every timer that comes due on the way, in order. */
	advance: (ms: number) => void;
}

export const fakeClock = (start = 1_000_000): FakeClock => {
	let now = start;
	let timers: { at: number; run: () => void }[] = [];

	return {
		now: () => now,
		after: (ms, run) => {
			const timer = { at: now + ms, run };

			timers.push(timer);

			return () => {
				timers = timers.filter((t) => t !== timer);
			};
		},
		advance: (ms) => {
			const end = now + ms;

			for (;;) {
				const [due] = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at);

				if (!due) {
					break;
				}

				timers = timers.filter((t) => t !== due);
				now = Math.max(now, due.at);
				due.run();
			}

			now = end;
		},
	};
};

interface FakeOmnioSocket {
	isClosed: boolean;
	open: () => void;
	/** Omnio ends the line on its own */
	drop: () => void;
	fail: (message: string) => void;
	message: (data: string) => void;
}

/** Stands in for Omnio: records what the relay sends, and speaks for it. */
export const fakeOmnio = () => {
	const sent: Record<string, unknown>[] = [];
	const audio: Uint8Array[] = [];
	const creates: { apiKey: string; body: Record<string, unknown> }[] = [];
	const sockets: FakeOmnioSocket[] = [];
	let hold: Promise<unknown> | null = null;

	const latest = (): FakeOmnioSocket => {
		const socket = sockets.at(-1);

		if (!socket) {
			throw new Error('no voice line was opened');
		}

		return socket;
	};

	const transport: OmnioTransport = {
		create: async (apiKey, body) => {
			creates.push({ apiKey, body: JSON.parse(body) as Record<string, unknown> });
			await hold;

			return { ws_url: 'wss://omnio.test', temp_api_key: 'tmp', interaction_id: 'i1' };
		},
		open: (_interaction, events) => {
			const socket: FakeOmnioSocket = {
				isClosed: false,
				open: events.onOpen,
				drop: () => {
					socket.isClosed = true;
					events.onClose();
				},
				fail: events.onError,
				message: events.onMessage,
			};

			sockets.push(socket);

			return {
				send: (data) => {
					if (typeof data === 'string') {
						sent.push(JSON.parse(data) as Record<string, unknown>);
					} else {
						audio.push(data);
					}
				},
				close: async () => {
					socket.isClosed = true;
				},
			};
		},
	};

	return {
		transport,
		sent,
		audio,
		creates,
		sockets,
		latest,
		/** Creates answer only once this resolves */
		holdCreates: (until: Promise<unknown>) => {
			hold = until;
		},
		event: (message: Record<string, unknown>) => latest().message(JSON.stringify(message)),
		toolCall: (callId: string, request: string) =>
			latest().message(
				JSON.stringify({
					type: 'tool_call',
					call_id: callId,
					name: 'workspace',
					arguments: { request },
				}),
			),
		toolResults: () =>
			sent
				.filter((m) => m.type === 'tool_result')
				.map((m) => ({
					callId: m.call_id,
					result: JSON.parse(String(m.result)) as Record<string, unknown>,
				})),
	};
};

/** A socket that keeps what it was sent and how it was closed. */
export const fakeSocket = () => {
	const sent: ServerMessage[] = [];
	const closed: { code: number | undefined; reason: string | undefined }[] = [];

	return {
		sent,
		closed,
		send: (data: string) => sent.push(serverMessageSchema.parse(JSON.parse(data))),
		close: (code?: number, reason?: string) => {
			closed.push({ code, reason });
		},
	};
};

/** Jev as a table: picks `choice` for every request, and keeps what it was asked. */
export const fakeJev = (choice: string, confidence = 0.9): JevClient & { asked: string[] } => {
	const asked: string[] = [];

	return {
		asked,
		ask: async (state) => {
			asked.push(state);

			return { action: { choice, confidence, probabilities: { [choice]: confidence } } };
		},
	};
};

export const quietHaiku: HaikuClient = { fill: async () => ({}), reply: async () => '' };
