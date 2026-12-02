// /api/v1: the chat API's HTTP side. Reads come off the store's State (read.ts), actions are checked
// against it and dispatched as the page's own Actions (act.ts), and /events streams what changed
// (events.ts) as server-sent events. Logs carry the route, the status and the time — never a body,
// which holds the developer's words.
import { z } from 'zod';
import { createLogger } from '../log.js';
import type { RunSetupCommand } from '../crew/api.js';
import { readMachine, toLocalRef } from '../shared/machine-ref.js';
import type { Store } from '../state/store.js';
import {
	planAllowDenial,
	planAnswer,
	planDevAction,
	planDevFix,
	planSessionAction,
	planTaskAction,
	planTaskCreate,
	planToolRun,
	type ActPlan,
	type SessionRequest,
} from './act.js';
import { dedupeEvents, diffStates } from './events.js';
import {
	findApiTask,
	listMachines,
	listSessions,
	listTasks,
	listTools,
	listWorkstreams,
	readDevServers,
	readSession,
	toApiAsk,
} from './read.js';
import {
	API_PREFIX,
	answerBodySchema,
	logsQuerySchema,
	modeBodySchema,
	modelBodySchema,
	nameBodySchema,
	sendBodySchema,
	streamQuerySchema,
	taskCreateBodySchema,
	taskQuerySchema,
	toolRunBodySchema,
	type ApiErrorCode,
	type ApiEvent,
} from './schema.js';

const log = createLogger('api');

// The largest body is a task's: 20 000 characters of text, up to four bytes each.
const MAX_BODY_BYTES = 128 * 1024;
// Events are gathered this long and sent once each: a turn's text deltas are one change, not hundreds.
const FLUSH_MS = 100;
// A comment line this often keeps proxies from closing a quiet stream, and checks a phone's key.
const HEARTBEAT_MS = 15_000;

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
	UNAUTHORIZED: 401,
	ORIGIN_NOT_ALLOWED: 403,
	NOT_FOUND: 404,
	METHOD_NOT_ALLOWED: 405,
	UNSUPPORTED_MEDIA_TYPE: 415,
	BODY_TOO_LARGE: 413,
	INVALID_BODY: 400,
	SESSION_NOT_FOUND: 404,
	WORKSTREAM_NOT_FOUND: 404,
	ASK_NOT_OPEN: 409,
	ASK_KIND_MISMATCH: 409,
	DENIAL_NOT_FOUND: 404,
	QUEUED_NOT_FOUND: 404,
	TASK_NOT_FOUND: 404,
	TASK_CLOSED: 409,
	TOOL_NOT_FOUND: 404,
	SERVER_NOT_FOUND: 404,
	NAME_TAKEN: 409,
	CREW_FAILED: 502,
	UNAVAILABLE: 503,
	INTERNAL: 500,
};

export interface ApiCaller {
	// cookie: the page's session cookie, so a write must come from the page's own origin.
	via: 'cookie' | 'bearer';
	phoneId: string | null;
}

// Bun's server, as far as an event stream needs it.
export interface StreamServer {
	timeout: (request: Request, seconds: number) => void;
}

export interface CreateChatApiOptions {
	store: Store;
	readOrigins: () => string[];
	authorize: (request: Request) => ApiCaller | null;
	// A phone removed since its stream opened: that stream ends at the next heartbeat.
	isStillAuthorized: (caller: ApiCaller) => boolean;
	// Dev logs; without it they answer 503.
	runCrew?: RunSetupCommand;
	now?: () => number;
	flushMs?: number;
	heartbeatMs?: number;
}

export interface ChatApi {
	handle: (request: Request, server?: StreamServer) => Promise<Response>;
	countStreams: () => number;
	stop: () => void;
}

class ApiFailure extends Error {
	constructor(
		readonly code: ApiErrorCode,
		message: string,
	) {
		super(message);
	}
}

const fail = (code: ApiErrorCode, message: string): Response =>
	Response.json({ error: { code, message } }, { status: STATUS_BY_CODE[code] });

const accepted = (): Response => Response.json({ ok: true }, { status: 202 });

interface RouteContext {
	request: Request;
	params: string[];
	url: URL;
	caller: ApiCaller;
	server?: StreamServer;
}

interface Route {
	method: 'GET' | 'POST' | 'DELETE';
	// Segments after /api/v1; ':' marks a parameter, decoded (a ref's '/' and '#' come encoded).
	pattern: string[];
	run: (context: RouteContext) => Response | Promise<Response>;
}

const matchRoute = (route: Route, segments: string[]): string[] | null => {
	if (route.pattern.length !== segments.length) {
		return null;
	}

	const params: string[] = [];

	for (const [index, part] of route.pattern.entries()) {
		const segment = segments[index] ?? '';

		if (part.startsWith(':')) {
			params.push(segment);
		} else if (part !== segment) {
			return null;
		}
	}

	return params;
};

const readQuery = <T extends z.ZodType>(url: URL, schema: T): z.infer<T> => {
	const parsed = schema.safeParse(Object.fromEntries(url.searchParams));

	if (!parsed.success) {
		throw new ApiFailure('INVALID_BODY', parsed.error.issues[0]?.message ?? 'invalid query');
	}

	return parsed.data;
};

const readBody = async <T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> => {
	if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
		throw new ApiFailure('UNSUPPORTED_MEDIA_TYPE', 'expected application/json');
	}

	if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
		throw new ApiFailure('BODY_TOO_LARGE', 'body too large');
	}

	const text = await request.text();

	if (text.length > MAX_BODY_BYTES) {
		throw new ApiFailure('BODY_TOO_LARGE', 'body too large');
	}

	let value: unknown;

	try {
		value = JSON.parse(text);
	} catch {
		throw new ApiFailure('INVALID_BODY', 'invalid JSON');
	}

	const parsed = schema.safeParse(value);

	if (!parsed.success) {
		throw new ApiFailure('INVALID_BODY', parsed.error.issues[0]?.message ?? 'invalid body');
	}

	return parsed.data;
};

// null: a segment that is not valid percent-encoding.
const decodeSegments = (path: string): string[] | null => {
	try {
		return path === '' ? [] : path.split('/').map((segment) => decodeURIComponent(segment));
	} catch {
		return null;
	}
};

const devLogsReplySchema = z.object({ lines: z.array(z.string()) });

interface StreamClient {
	caller: ApiCaller;
	write: (chunk: string) => void;
	close: () => void;
}

export const createChatApi = (options: CreateChatApiOptions): ChatApi => {
	const { store } = options;
	const now = options.now ?? Date.now;
	const streams = new Set<StreamClient>();
	let pending: ApiEvent[] = [];
	let flushTimer: ReturnType<typeof setTimeout> | null = null;
	let previous = store.state;

	// Synchronous with the check before it: nothing else dispatches in between, so an ask found open
	// is still the one answered.
	const apply = (plan: ActPlan): Response => {
		if (!plan.ok) {
			throw new ApiFailure(plan.code, plan.message);
		}

		for (const input of plan.inputs) {
			store.dispatch(input);
		}

		return accepted();
	};

	const sessionAction =
		<T extends z.ZodType>(schema: T, build: (body: z.infer<T>) => SessionRequest) =>
		async ({ request, params }: RouteContext): Promise<Response> =>
			apply(
				planSessionAction(store.state, params[0] ?? '', build(await readBody(request, schema))),
			);

	const bareSessionAction =
		(sessionRequest: SessionRequest) =>
		({ params }: RouteContext): Response =>
			apply(planSessionAction(store.state, params[0] ?? '', sessionRequest));

	const readDevLogs = async ({ params, url }: RouteContext): Promise<Response> => {
		const [workstream = '', server = ''] = params;
		const { runCrew } = options;

		if (!store.state.sessions[workstream]) {
			throw new ApiFailure('WORKSTREAM_NOT_FOUND', `There is no workstream ${workstream}.`);
		}

		if (!runCrew) {
			throw new ApiFailure('UNAVAILABLE', 'crew is not available here');
		}

		const { lines } = readQuery(url, logsQuerySchema);
		// Set up's door: crew on the workstream's own machine, through its link when that is a remote.
		const reply = await runCrew(readMachine(workstream), {
			type: 'dev_logs',
			ref: toLocalRef(workstream),
			server,
			lines,
		});

		if (reply.kind !== 'ran' || reply.result.code !== 0) {
			const message =
				reply.kind === 'failed'
					? reply.error
					: reply.kind === 'ran'
						? reply.result.stderr.trim() || `crew exited ${reply.result.code}`
						: 'crew did not answer';

			throw new ApiFailure('CREW_FAILED', message);
		}

		const parsed = devLogsReplySchema.safeParse(JSON.parse(reply.result.stdout || 'null'));

		return Response.json({ workstream, server, lines: parsed.success ? parsed.data.lines : [] });
	};

	const openStream = ({ request, caller, server }: RouteContext): Response => {
		// Bun closes a connection idle for 10 s by default: an event stream is idle by nature.
		server?.timeout(request, 0);

		let client: StreamClient | null = null;
		let heartbeat: ReturnType<typeof setInterval> | null = null;
		const encoder = new TextEncoder();

		const end = () => {
			if (heartbeat) {
				clearInterval(heartbeat);
			}

			if (client) {
				streams.delete(client);
				log.info('event stream closed', { phone: caller.phoneId, streams: streams.size });
				client = null;
			}
		};

		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const opened: StreamClient = {
					caller,
					write: (chunk) => controller.enqueue(encoder.encode(chunk)),
					close: () => {
						end();
						controller.close();
					},
				};

				client = opened;
				streams.add(opened);
				opened.write(
					`retry: 2000\ndata: ${JSON.stringify({ type: 'hello', seq: store.state.seq })}\n\n`,
				);
				heartbeat = setInterval(() => {
					if (!options.isStillAuthorized(caller)) {
						log.info('event stream revoked', { phone: caller.phoneId });
						opened.close();

						return;
					}

					opened.write(': ping\n\n');
				}, options.heartbeatMs ?? HEARTBEAT_MS);
				heartbeat.unref?.();
				log.info('event stream opened', { phone: caller.phoneId, streams: streams.size });
			},
			cancel: end,
		});

		request.signal.addEventListener('abort', end);

		return new Response(body, {
			headers: {
				'content-type': 'text/event-stream; charset=utf-8',
				'cache-control': 'no-store',
				'x-accel-buffering': 'no',
			},
		});
	};

	const routes: Route[] = [
		{
			method: 'GET',
			pattern: ['machines'],
			run: () => Response.json({ machines: listMachines(store.state) }),
		},
		{
			method: 'GET',
			pattern: ['workstreams'],
			run: () => Response.json({ workstreams: listWorkstreams(store.state) }),
		},
		{
			method: 'GET',
			pattern: ['sessions'],
			run: () => Response.json({ sessions: listSessions(store.state) }),
		},
		{
			method: 'GET',
			pattern: ['sessions', ':ref'],
			run: ({ params, url }) => {
				const ref = params[0] ?? '';
				const query = readQuery(url, streamQuerySchema);
				const session = readSession({ state: store.state, ref, ...query });

				if (!session) {
					throw new ApiFailure('SESSION_NOT_FOUND', `There is no session ${ref}.`);
				}

				return Response.json(session);
			},
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'send'],
			run: sessionAction(sendBodySchema, (body) => ({ type: 'send', text: body.text })),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'interrupt'],
			run: bareSessionAction({ type: 'interrupt' }),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'model'],
			run: sessionAction(modelBodySchema, (body) => ({ type: 'set_model', model: body.model })),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'mode'],
			run: sessionAction(modeBodySchema, (body) => ({ type: 'set_mode', mode: body.mode })),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'name'],
			run: sessionAction(nameBodySchema, (body) => ({ type: 'rename', name: body.name })),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'activate'],
			run: bareSessionAction({ type: 'activate' }),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'deactivate'],
			run: bareSessionAction({ type: 'deactivate' }),
		},
		{
			method: 'POST',
			pattern: ['sessions', ':ref', 'queue', ':id', 'send-now'],
			run: ({ params }) =>
				apply(
					planSessionAction(store.state, params[0] ?? '', {
						type: 'send_queued_now',
						queuedId: params[1] ?? '',
					}),
				),
		},
		{
			method: 'DELETE',
			pattern: ['sessions', ':ref', 'queue', ':id'],
			run: ({ params }) =>
				apply(
					planSessionAction(store.state, params[0] ?? '', {
						type: 'take_back_queued',
						queuedId: params[1] ?? '',
					}),
				),
		},
		{
			method: 'GET',
			pattern: ['asks'],
			run: () => Response.json({ asks: store.state.asks.map(toApiAsk) }),
		},
		{
			method: 'POST',
			pattern: ['asks', ':id', 'answer'],
			run: async ({ request, params }) => {
				const body = await readBody(request, answerBodySchema);

				return apply(planAnswer(store.state, params[0] ?? '', body));
			},
		},
		{
			method: 'POST',
			pattern: ['denials', ':id', 'allow'],
			run: ({ params }) => apply(planAllowDenial(store.state, params[0] ?? '')),
		},
		{
			method: 'GET',
			pattern: ['tasks'],
			run: ({ url }) =>
				Response.json({ tasks: listTasks(store.state, readQuery(url, taskQuerySchema)) }),
		},
		{
			method: 'POST',
			pattern: ['tasks'],
			run: async ({ request }) =>
				apply(planTaskCreate(store.state, await readBody(request, taskCreateBodySchema))),
		},
		{
			method: 'GET',
			pattern: ['tasks', ':ref'],
			run: ({ params }) => {
				const ref = params[0] ?? '';
				const task = findApiTask(store.state, ref);

				if (!task) {
					throw new ApiFailure('TASK_NOT_FOUND', `There is no task ${ref}.`);
				}

				return Response.json(task);
			},
		},
		...(['start', 'stop', 'hand', 'close'] as const).map(
			(verb): Route => ({
				method: 'POST',
				pattern: ['tasks', ':ref', verb],
				run: ({ params }) => apply(planTaskAction(store.state, params[0] ?? '', verb)),
			}),
		),
		{
			method: 'GET',
			pattern: ['tools'],
			run: () => Response.json({ tools: listTools(store.state) }),
		},
		{
			method: 'POST',
			pattern: ['tools', ':id', 'run'],
			run: async ({ request, params }) => {
				const { workstream } = await readBody(request, toolRunBodySchema);

				return apply(planToolRun(store.state, params[0] ?? '', workstream));
			},
		},
		{
			method: 'GET',
			pattern: ['workstreams', ':ref', 'servers'],
			run: ({ params }) => {
				const workstream = params[0] ?? '';

				if (!store.state.sessions[workstream]) {
					throw new ApiFailure('WORKSTREAM_NOT_FOUND', `There is no workstream ${workstream}.`);
				}

				return Response.json(readDevServers(store.state, workstream));
			},
		},
		...(['start', 'stop', 'restart'] as const).map(
			(verb): Route => ({
				method: 'POST',
				pattern: ['workstreams', ':ref', 'servers', verb],
				run: ({ params }) => apply(planDevAction(store.state, params[0] ?? '', verb)),
			}),
		),
		{
			method: 'GET',
			pattern: ['workstreams', ':ref', 'servers', ':name', 'logs'],
			run: readDevLogs,
		},
		{
			method: 'POST',
			pattern: ['workstreams', ':ref', 'servers', ':name', 'fix'],
			run: ({ params }) =>
				apply(
					planDevFix({
						state: store.state,
						workstream: params[0] ?? '',
						server: params[1] ?? '',
						now: now(),
					}),
				),
		},
		{ method: 'GET', pattern: ['events'], run: openStream },
	];

	const findRoute = (method: string, segments: string[]) => {
		let isPathKnown = false;

		for (const route of routes) {
			const params = matchRoute(route, segments);

			if (!params) {
				continue;
			}

			if (route.method === method) {
				return { route, params };
			}

			isPathKnown = true;
		}

		return isPathKnown ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND';
	};

	const flush = () => {
		flushTimer = null;

		const events = dedupeEvents(pending);

		pending = [];

		if (events.length === 0) {
			return;
		}

		const chunk = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');

		for (const stream of streams) {
			stream.write(chunk);
		}

		log.debug('events sent', { count: events.length, streams: streams.size });
	};

	const unsubscribe = store.subscribe((_stamped, state) => {
		const events = diffStates(previous, state);

		previous = state;

		if (events.length === 0 || streams.size === 0) {
			return;
		}

		pending.push(...events);
		flushTimer ??= setTimeout(flush, options.flushMs ?? FLUSH_MS);
	});

	const handle = async (request: Request, server?: StreamServer): Promise<Response> => {
		const startedAt = now();
		const url = new URL(request.url);
		const path = url.pathname.slice(API_PREFIX.length).replace(/^\/|\/$/g, '');
		const segments = decodeSegments(path);
		const found = segments ? findRoute(request.method, segments) : 'NOT_FOUND';
		const label = typeof found === 'string' ? 'unknown' : found.route.pattern.join('/');

		const refuse = (code: ApiErrorCode, message: string): Response => {
			log.warn('api refused', { method: request.method, route: label, code });

			return fail(code, message);
		};

		const caller = options.authorize(request);

		if (!caller) {
			return refuse('UNAUTHORIZED', 'unauthorized');
		}

		// A cookie rides along on a cross-site request: only the page's own origin may act with one.
		if (
			caller.via === 'cookie' &&
			request.method !== 'GET' &&
			!options.readOrigins().includes(request.headers.get('origin') ?? '')
		) {
			return refuse('ORIGIN_NOT_ALLOWED', 'origin not allowed');
		}

		if (typeof found === 'string') {
			return refuse(found, found === 'NOT_FOUND' ? 'not found' : 'method not allowed');
		}

		try {
			const response = await found.route.run({
				request,
				params: found.params,
				url,
				caller,
				...(server ? { server } : {}),
			});

			log.info('api', {
				method: request.method,
				route: label,
				status: response.status,
				ms: now() - startedAt,
				phone: caller.phoneId,
			});

			return response;
		} catch (error) {
			if (error instanceof ApiFailure) {
				return refuse(error.code, error.message);
			}

			log.error('api failed', { method: request.method, route: label, error: String(error) });

			return fail('INTERNAL', 'internal error');
		}
	};

	return {
		handle,
		countStreams: () => streams.size,
		stop: () => {
			unsubscribe();

			if (flushTimer) {
				clearTimeout(flushTimer);
			}

			for (const stream of [...streams]) {
				stream.close();
			}
		},
	};
};
