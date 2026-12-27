// /api/v1: the chat API's HTTP side. Reads come off the store's State (read.ts), actions are checked
// against it and dispatched as the page's own Actions (act.ts), and /events streams what changed
// (event-stream.ts). Logs carry the route, the status, the time and the phone — never a body, which
// holds the developer's words.
import type { z } from 'zod';
import { createLogger } from '../log.js';
import { LOCAL_MACHINE, SETUP_REF } from '../shared/machine-ref.js';
import type { RunSetupCommand } from '../crew/api.js';
import type { OpenRefusal, Os } from '../os/os.js';
import { type BucketRule, RateLimiter } from '../os/rate-limit.js';
import type { Push } from '../push/push-service.js';
import type { Store } from '../state/store.js';
import {
	planAllowDenial,
	planAnswer,
	planDebugNote,
	planDismissDenial,
	planDevAction,
	planDevFix,
	planSessionAction,
	planTaskAction,
	planTaskCreate,
	planDismissNotice,
	planToolAdd,
	planToolRemove,
	planToolRun,
	planToolSet,
	type ActPlan,
	type SessionRequest,
} from './act.js';
import type { FirstRun } from '../memory/first-run.js';
import { writePageLog } from './page-log.js';
import { readDevLogs } from './dev-logs.js';
import { createEventHub, type StreamCaller, type StreamServer } from './event-stream.js';
import {
	planGroupCreate,
	planGroupJoin,
	planGroupLeave,
	planGroupRename,
	planUngroup,
} from './group-acts.js';
import {
	findApiTask,
	isWorkstream,
	listGroups,
	listMachines,
	listAsks,
	listDenials,
	listSessions,
	listTasks,
	listTools,
	listWorkstreams,
	readDevServers,
	readSession,
	readStatus,
	readSessionRuns,
	toApiAsk,
	toApiDenial,
} from './read.js';
import {
	ApiFailure,
	decodeSegments,
	matchRoute,
	readBody,
	readQuery,
	readServerName,
	type Method,
	type Route,
	type RouteContext,
	type RouteMatch,
} from './request.js';
import { VERSION } from '../version.js';
import { addPlainSession } from './start-session.js';
import {
	API_PREFIX,
	answerBodySchema,
	debugNoteBodySchema,
	groupCreateBodySchema,
	groupMemberBodySchema,
	groupUpdateBodySchema,
	logsQuerySchema,
	modeBodySchema,
	modelBodySchema,
	nameBodySchema,
	noticeDismissBodySchema,
	pageLogBodySchema,
	pushSettingsBodySchema,
	pushSubscribeBodySchema,
	reloadBodySchema,
	sendBodySchema,
	startSessionBodySchema,
	streamQuerySchema,
	taskCreateBodySchema,
	taskQuerySchema,
	toolBodySchema,
	toolRunBodySchema,
	turnLogBodySchema,
	type ApiClaudeStatus,
	type ApiError,
	type ApiErrorCode,
	type ApiOsConfig,
	type ApiOsSession,
	type ApiPush,
	type ApiStartedSession,
} from './schema.js';

const log = createLogger('api');
// Chat's spoken turns: crew server logs --cat=os-turn.
const turnLog = createLogger('os-turn');

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
	UNAUTHORIZED: 401,
	ORIGIN_NOT_ALLOWED: 403,
	NOT_FOUND: 404,
	METHOD_NOT_ALLOWED: 405,
	UNSUPPORTED_MEDIA_TYPE: 415,
	BODY_TOO_LARGE: 413,
	INVALID_BODY: 400,
	INVALID_QUERY: 400,
	SESSION_NOT_FOUND: 404,
	WORKSTREAM_NOT_FOUND: 404,
	ASK_NOT_OPEN: 409,
	ASK_KIND_MISMATCH: 409,
	ASK_WAITING: 409,
	DENIAL_NOT_FOUND: 404,
	QUEUED_NOT_FOUND: 404,
	ATTACHMENT_NOT_FOUND: 404,
	TASK_NOT_FOUND: 404,
	TASK_CLOSED: 409,
	TASK_OPEN: 409,
	NOTICE_CHANGED: 409,
	TOOL_NOT_FOUND: 404,
	SERVER_NOT_FOUND: 404,
	NAME_TAKEN: 409,
	NAME_UNCHANGED: 409,
	NOT_RUNNING: 409,
	MODE_FIXED: 409,
	GROUP_NOT_FOUND: 404,
	NOT_ACTIVE: 409,
	CREW_FAILED: 502,
	UNAVAILABLE: 503,
	RATE_LIMITED: 429,
	INTERNAL: 500,
};

export interface ApiCaller {
	// cookie: the page's session cookie, so a write must come from the page's own origin.
	via: 'cookie' | 'bearer';
	phoneId: string | null;
}

export interface CreateChatApiOptions {
	store: Store;
	readOrigins: () => string[];
	authorize: (request: Request) => ApiCaller | null;
	// A phone removed since its stream opened: that stream ends at the next heartbeat.
	isStillAuthorized: (caller: StreamCaller) => boolean;
	// Dev logs; without it they answer 503.
	runCrew?: RunSetupCommand;
	// Chat's sessions; without them its routes answer 503.
	os?: OsRoutes;
	// The page's first run; without it there is none.
	firstRun?: Pick<FirstRun, 'isOnboarded' | 'isUnderway' | 'begin' | 'finish'>;
	readClaude?: () => Promise<ApiClaudeStatus>;
	// The phones' notifications; without it their routes answer 503.
	push?: PushRoutes;
	flushMs?: number;
	heartbeatMs?: number;
	maxStreams?: number;
	maxStreamsPerCaller?: number;
}

export type OsRoutes = Pick<Os, 'readConfig' | 'openSession' | 'hasSession'>;

export type PushRoutes = Pick<
	Push,
	| 'publicKey'
	| 'listPhones'
	| 'read'
	| 'subscribe'
	| 'setWantsFinished'
	| 'unsubscribe'
	| 'sendTest'
>;

const PUSH_LIMITS: Record<'test', BucketRule> = { test: { capacity: 5, refillMs: 10_000 } };

// Where a phone's browser takes a subscription at all: HTTPS, or this machine itself.
const isSecureOrigin = (origin: string): boolean => {
	const { protocol, hostname } = new URL(origin);

	return protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
};

const OPEN_REFUSALS: Record<OpenRefusal, { code: ApiErrorCode; message: string }> = {
	RATE_LIMITED: { code: 'RATE_LIMITED', message: 'Too many new sessions; try again in a moment.' },
	FULL: { code: 'UNAVAILABLE', message: 'Too many Chat tabs are open.' },
};

interface ChatApi {
	handle: (request: Request, server?: StreamServer) => Promise<Response>;
	countStreams: () => number;
	endRevoked: () => void;
	stop: () => void;
}

const fail = (code: ApiErrorCode, message: string, headers?: Record<string, string>): Response =>
	Response.json({ error: { code, message } } satisfies ApiError, {
		status: STATUS_BY_CODE[code],
		headers,
	});

export const createChatApi = (options: CreateChatApiOptions): ChatApi => {
	const { store } = options;
	const hub = createEventHub({
		store,
		isStillAuthorized: options.isStillAuthorized,
		...(options.flushMs === undefined ? {} : { flushMs: options.flushMs }),
		...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
		...(options.maxStreams === undefined ? {} : { maxStreams: options.maxStreams }),
		...(options.maxStreamsPerCaller === undefined
			? {}
			: { maxStreamsPerCaller: options.maxStreamsPerCaller }),
	});

	// Synchronous with the check before it: nothing else dispatches in between, so an ask found open
	// is still the one answered.
	const apply = (plan: ActPlan): Response => {
		if (!plan.ok) {
			throw new ApiFailure(plan.code, plan.message);
		}

		for (const input of plan.inputs) {
			store.dispatch(input);
		}

		return Response.json({ ok: true, ...(plan.isQueued ? { queued: true } : {}) }, { status: 202 });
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

	const requireWorkstream = (ref: string): void => {
		if (!isWorkstream(store.state, ref)) {
			throw new ApiFailure('WORKSTREAM_NOT_FOUND', `There is no workstream ${ref}.`);
		}
	};

	const openStream = ({ request, caller, server }: RouteContext): Response => {
		const response = hub.open({ request, caller, ...(server ? { server } : {}) });

		if (!response) {
			throw new ApiFailure('UNAVAILABLE', 'too many event streams are open');
		}

		return response;
	};

	// Taken from the request until their sessions are listed (start-session.ts).
	const namesBeingMade = new Map<string, string | null>();

	const requireOs = (): OsRoutes => {
		if (!options.os) {
			throw new ApiFailure('UNAVAILABLE', 'Chat is not available here');
		}

		return options.os;
	};

	const pushLimiter = new RateLimiter({ rules: PUSH_LIMITS });

	const requirePush = (): PushRoutes => {
		if (!options.push) {
			throw new ApiFailure('UNAVAILABLE', 'notifications are not available here');
		}

		return options.push;
	};

	// Only a phone gets them, and each turns on only its own.
	const requirePhone = ({ phoneId }: ApiCaller): string => {
		if (!phoneId) {
			throw new ApiFailure('UNAVAILABLE', 'Notifications are turned on from the phone itself.');
		}

		return phoneId;
	};

	const notSubscribed = (): ApiFailure =>
		new ApiFailure('NOT_FOUND', 'This phone gets no notifications.');

	const readPush = ({ phoneId }: ApiCaller): Response => {
		const push = requirePush();

		return Response.json(
			{
				publicKey: push.publicKey,
				mine: phoneId ? push.read(phoneId) : null,
				phones: phoneId ? [] : push.listPhones(),
			} satisfies ApiPush,
			{ headers: { 'cache-control': 'no-store' } },
		);
	};

	// Never shown on a phone, so never begun or ended by one.
	const requireFirstRun = (caller: ApiCaller): NonNullable<CreateChatApiOptions['firstRun']> => {
		if (!options.firstRun || caller.phoneId !== null) {
			throw new ApiFailure('UNAVAILABLE', 'the first run is not available here');
		}

		return options.firstRun;
	};

	// Claude Code can be minutes old: Crew's start, at the server's own, may have found none.
	const startCrew = (): void => {
		store.dispatch({ type: 'activate', ref: SETUP_REF });
	};

	const routes: Route[] = [
		{
			method: 'GET',
			pattern: ['os'],
			// Read again after a key is set: no cache may answer for it.
			run: ({ caller }) =>
				Response.json(
					{
						...requireOs().readConfig(),
						isPhone: caller.phoneId !== null,
						isOnboarded: caller.phoneId !== null || (options.firstRun?.isOnboarded() ?? true),
						isSettingUp: caller.phoneId === null && (options.firstRun?.isUnderway() ?? false),
						version: VERSION,
					} satisfies ApiOsConfig,
					{ headers: { 'cache-control': 'no-store' } },
				),
		},
		{
			method: 'POST',
			pattern: ['os', 'sessions'],
			run: ({ request, caller }) => {
				const opened = requireOs().openSession({
					phoneId: caller.phoneId,
					origin: request.headers.get('origin'),
				});

				if (!opened.ok) {
					const { code, message } = OPEN_REFUSALS[opened.reason];

					throw new ApiFailure(code, message);
				}

				return Response.json({ sessionId: opened.sessionId } satisfies ApiOsSession, {
					status: 201,
				});
			},
		},
		{
			method: 'GET',
			pattern: ['os', 'sessions', ':id'],
			run: ({ params, caller }) => {
				if (!requireOs().hasSession(params[0] ?? '', caller.phoneId)) {
					throw new ApiFailure('SESSION_NOT_FOUND', 'There is no such session.');
				}

				return Response.json({ ok: true });
			},
		},
		{
			method: 'POST',
			pattern: ['first-run'],
			run: ({ caller }) => {
				requireFirstRun(caller).begin();
				startCrew();

				return Response.json({ ok: true });
			},
		},
		{
			method: 'POST',
			pattern: ['onboarded'],
			run: ({ caller }) => {
				requireFirstRun(caller).finish();
				startCrew();

				return Response.json({ ok: true });
			},
		},
		{
			method: 'GET',
			pattern: ['claude'],
			run: async () => {
				if (!options.readClaude) {
					throw new ApiFailure('UNAVAILABLE', 'Claude Code cannot be checked here');
				}

				return Response.json(await options.readClaude(), {
					headers: { 'cache-control': 'no-store' },
				});
			},
		},
		{
			method: 'POST',
			pattern: ['log', 'page'],
			run: async ({ request, caller }) => {
				writePageLog(await readBody(request, pageLogBodySchema), caller.phoneId);

				return Response.json({ ok: true }, { status: 202 });
			},
		},
		{
			method: 'POST',
			pattern: ['log', 'turn'],
			run: async ({ request, caller }) => {
				const { heard, ...turn } = await readBody(request, turnLogBodySchema);

				// A dictation's words never reach the log, whatever the page sent.
				turnLog.info('turn', {
					...(turn.dictating ? {} : { heard: heard ?? '' }),
					...turn,
					phone: caller.phoneId,
				});

				return Response.json({ ok: true }, { status: 202 });
			},
		},
		{
			method: 'GET',
			pattern: ['machines'],
			run: () => Response.json({ machines: listMachines(store.state) }),
		},
		{
			method: 'GET',
			pattern: ['groups'],
			run: () => Response.json(listGroups(store.state)),
		},
		{
			method: 'POST',
			pattern: ['groups'],
			run: async ({ request }) =>
				apply(planGroupCreate(store.state, await readBody(request, groupCreateBodySchema))),
		},
		{
			method: 'POST',
			pattern: ['groups', ':id'],
			run: async ({ request, params }) => {
				const body = await readBody(request, groupUpdateBodySchema);

				return apply(planGroupRename(store.state, params[0] ?? '', body.name));
			},
		},
		{
			method: 'DELETE',
			pattern: ['groups', ':id'],
			run: ({ params }) => apply(planUngroup(store.state, params[0] ?? '')),
		},
		{
			method: 'POST',
			pattern: ['groups', ':id', 'members'],
			run: async ({ request, params }) => {
				const { ref } = await readBody(request, groupMemberBodySchema);

				return apply(planGroupJoin(store.state, params[0] ?? '', ref));
			},
		},
		{
			method: 'DELETE',
			pattern: ['groups', ':id', 'members', ':ref'],
			run: ({ params }) => apply(planGroupLeave(store.state, params[0] ?? '', params[1] ?? '')),
		},
		{
			method: 'POST',
			pattern: ['debug-notes'],
			run: async ({ request }) => {
				const { text, ref } = await readBody(request, debugNoteBodySchema);

				return apply(planDebugNote(store.state, text, ref));
			},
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
			method: 'POST',
			pattern: ['sessions'],
			run: async ({ request, server }) => {
				const body = await readBody(request, startSessionBodySchema);

				// Bun closes a connection idle for 10 s; crew on a slow machine takes longer to make one.
				server?.timeout(request, 0);

				if (body.machine !== LOCAL_MACHINE && !Object.hasOwn(store.state.machines, body.machine)) {
					throw new ApiFailure('INVALID_BODY', `There is no machine ${body.machine}.`);
				}

				const ref = await addPlainSession({
					state: store.state,
					runCrew: options.runCrew,
					names: namesBeingMade,
					...body,
				});

				store.dispatch({ type: 'activate', ref });

				return Response.json({ ref } satisfies ApiStartedSession, { status: 201 });
			},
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
			method: 'GET',
			pattern: ['sessions', ':ref', 'runs'],
			run: ({ params }) => {
				const ref = params[0] ?? '';
				const runs = readSessionRuns(store.state, ref);

				if (!runs) {
					throw new ApiFailure('SESSION_NOT_FOUND', `There is no session ${ref}.`);
				}

				return Response.json(runs);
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
			pattern: ['sessions', ':ref', 'reload'],
			run: sessionAction(reloadBodySchema, (body) => ({ type: 'reload', ...body })),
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
			method: 'DELETE',
			pattern: ['sessions', ':ref', 'attachments', ':id'],
			run: ({ params }) =>
				apply(
					planSessionAction(store.state, params[0] ?? '', {
						type: 'remove_attachment',
						attachmentId: params[1] ?? '',
					}),
				),
		},
		{
			method: 'GET',
			pattern: ['asks'],
			run: () => Response.json({ asks: listAsks(store.state).map(toApiAsk) }),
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
			method: 'GET',
			pattern: ['denials'],
			run: () => Response.json({ denials: listDenials(store.state).map(toApiDenial) }),
		},
		{
			method: 'POST',
			pattern: ['denials', ':id', 'allow'],
			run: ({ params }) => apply(planAllowDenial(store.state, params[0] ?? '')),
		},
		{
			method: 'POST',
			pattern: ['denials', ':id', 'dismiss'],
			run: ({ params }) => apply(planDismissDenial(store.state, params[0] ?? '')),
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
		...(['start', 'stop', 'hand', 'close', 'reopen'] as const).map(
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
				const body = await readBody(request, toolRunBodySchema);

				return apply(planToolRun(store.state, { toolId: params[0] ?? '', ...body }));
			},
		},
		{
			method: 'POST',
			pattern: ['tools'],
			run: async ({ request }) =>
				apply(planToolAdd(store.state, await readBody(request, toolBodySchema))),
		},
		{
			method: 'POST',
			pattern: ['tools', ':id'],
			run: async ({ request, params }) =>
				apply(planToolSet(store.state, params[0] ?? '', await readBody(request, toolBodySchema))),
		},
		{
			method: 'DELETE',
			pattern: ['tools', ':id'],
			run: ({ params }) => apply(planToolRemove(store.state, params[0] ?? '')),
		},
		{
			method: 'GET',
			pattern: ['status'],
			run: () => Response.json(readStatus(store.state)),
		},
		{
			method: 'POST',
			pattern: ['status', 'notice', 'dismiss'],
			run: async ({ request }) => {
				const { notice } = await readBody(request, noticeDismissBodySchema);

				return apply(planDismissNotice(store.state, notice));
			},
		},
		{
			method: 'GET',
			pattern: ['workstreams', ':ref', 'servers'],
			run: ({ params }) => {
				const workstream = params[0] ?? '';

				requireWorkstream(workstream);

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
			run: async ({ params, url }) =>
				Response.json(
					await readDevLogs({
						state: store.state,
						runCrew: options.runCrew,
						workstream: params[0] ?? '',
						server: readServerName(params[1] ?? ''),
						...readQuery(url, logsQuerySchema),
					}),
				),
		},
		{
			method: 'POST',
			pattern: ['workstreams', ':ref', 'servers', ':name', 'fix'],
			run: ({ params }) =>
				apply(planDevFix(store.state, params[0] ?? '', readServerName(params[1] ?? ''))),
		},
		{ method: 'GET', pattern: ['push'], run: ({ caller }) => readPush(caller) },
		{
			method: 'POST',
			pattern: ['push'],
			run: async ({ request, caller }) => {
				const phoneId = requirePhone(caller);
				const push = requirePush();
				// A tap opens crew at this address, so it is checked for a bearer caller too.
				const origin = request.headers.get('origin') ?? '';

				if (!options.readOrigins().includes(origin) || !isSecureOrigin(origin)) {
					throw new ApiFailure(
						'ORIGIN_NOT_ALLOWED',
						'Notifications need a secure address of crew.',
					);
				}

				const body = await readBody(request, pushSubscribeBodySchema);
				const refusal = push.subscribe(phoneId, { ...body, origin });

				if (refusal) {
					throw new ApiFailure(
						'INVALID_BODY',
						refusal === 'BAD_ENDPOINT'
							? "crew does not know this browser's push service."
							: 'These are not the keys of a push subscription.',
					);
				}

				return readPush(caller);
			},
		},
		{
			method: 'POST',
			pattern: ['push', 'settings'],
			run: async ({ request, caller }) => {
				const phoneId = requirePhone(caller);
				const { wantsFinished } = await readBody(request, pushSettingsBodySchema);

				if (!requirePush().setWantsFinished(phoneId, wantsFinished)) {
					throw notSubscribed();
				}

				return readPush(caller);
			},
		},
		{
			method: 'POST',
			pattern: ['push', 'test'],
			run: async ({ caller }) => {
				const phoneId = requirePhone(caller);
				const push = requirePush();

				if (!pushLimiter.allow('test', phoneId)) {
					throw new ApiFailure('RATE_LIMITED', 'Too many tests; try again in a moment.');
				}

				const outcome = await push.sendTest(phoneId);

				if (outcome === null) {
					throw notSubscribed();
				}

				if (outcome !== 'sent') {
					throw new ApiFailure(
						'UNAVAILABLE',
						outcome === 'retry'
							? "crew couldn't get the test to this phone's push service. Check that the computer is online, then try again."
							: "The test didn't get through. Turn notifications off and on, then try again.",
					);
				}

				return Response.json({ ok: true });
			},
		},
		{
			method: 'DELETE',
			pattern: ['push'],
			run: ({ caller }) => {
				requirePush().unsubscribe(requirePhone(caller));

				return readPush(caller);
			},
		},
		{ method: 'GET', pattern: ['events'], run: openStream },
	];

	const findRoute = (method: string, segments: string[]): RouteMatch => {
		const allow: Method[] = [];

		for (const route of routes) {
			const params = matchRoute(route, segments);

			if (!params) {
				continue;
			}

			if (route.method === method) {
				return { kind: 'found', route, params };
			}

			allow.push(route.method);
		}

		return allow.length > 0 ? { kind: 'wrong_method', allow } : { kind: 'none' };
	};

	const handle = async (request: Request, server?: StreamServer): Promise<Response> => {
		const startedAt = Date.now();
		const url = new URL(request.url);
		const path = url.pathname.slice(API_PREFIX.length).replace(/^\/|\/$/g, '');
		const segments = decodeSegments(path);
		const found: RouteMatch = segments ? findRoute(request.method, segments) : { kind: 'none' };
		const label = found.kind === 'found' ? found.route.pattern.join('/') : 'unknown';
		const caller = options.authorize(request);

		const refuse = (
			code: ApiErrorCode,
			message: string,
			headers?: Record<string, string>,
		): Response => {
			log.warn('api refused', {
				method: request.method,
				route: label,
				code,
				phone: caller?.phoneId ?? null,
			});

			return fail(code, message, headers);
		};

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

		if (found.kind === 'none') {
			return refuse('NOT_FOUND', 'not found');
		}

		if (found.kind === 'wrong_method') {
			return refuse('METHOD_NOT_ALLOWED', 'method not allowed', { allow: found.allow.join(', ') });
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
				ms: Date.now() - startedAt,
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

	return { handle, countStreams: hub.count, endRevoked: hub.endRevoked, stop: hub.stop };
};
