import { randomUUID } from 'node:crypto';
import type { Server, ServerWebSocket } from 'bun';
import type { Store } from '../state/store.js';
import { createLogger } from '../log.js';
import {
	authorizeRequest,
	createSessionCookie,
	areTokensEqual,
	authorizeKey,
	checkRequest,
	isSecureRequest,
	readBearerKey,
	type Authorization,
} from './auth.js';
import { API_PREFIX } from '../api/schema.js';
import {
	createChatApi,
	type ApiCaller,
	type CreateChatApiOptions as ChatApiOptions,
} from '../api/http.js';
import type { PushRoutes } from '../api/push-routes.js';
import { deviceFromUserAgent, type FindPhone, type Phone, type RecordPhoneSeen } from './phones.js';
import { createPhoneRoutes } from './phone-page.js';
import { handleCrewRequest, type RunSetupCommand } from '../crew/api.js';
import { handleAttachRequest, type AttachFile } from './attach.js';
import type { Os } from '../os/os.js';
import type { Push } from '../push/push-service.js';
import type { MediaFile } from '../sessions/media.js';

const log = createLogger('gateway');

// The socket (/ws/os/<session>): a Chat tab's session, its words and its audio. null: an earlier
// release's page on /ws, which is told to reload and nothing else.
export interface ClientData {
	sessionId: string | null;
}

const PHONE_SWEEP_MS = 2000;

export interface GatewayOptions {
	store: Store;
	token: string;
	port: number;
	listAllowedOrigins: (port: number) => string[];
	index: Bun.HTMLBundle | Response;
	readHealth: () => Record<string, unknown>;
	// A stored image by its name in the server's media folder — nothing else on disk is ever served.
	readMedia?: (name: string) => MediaFile;
	// The page's crew commands (POST /api/crew); tests pass a fake. Without it the route answers 503.
	runCrew?: RunSetupCommand;
	// A file attached on a session's page (POST /api/attach). Without it the route answers 503.
	attachFile?: AttachFile;
	// The page's first run and its check of Claude Code (GET /api/v1/os, /claude; POST /first-run, /onboarded).
	firstRun?: ChatApiOptions['firstRun'];
	readClaude?: ChatApiOptions['readClaude'];
	// Chat's sessions (/api/v1/os, /ws/os/<session>). Without them those routes answer 503.
	os?: Os;
	// The phones' notifications (/api/v1/push). Without it those routes answer 503.
	push?: PushRoutes & Pick<Push, 'endRevoked'>;
	// Phones signed in with their own key (phones.json, read per request). Without it only the token works.
	findPhone?: FindPhone;
	hasPhone?: (id: string) => boolean;
	recordPhoneSeen?: RecordPhoneSeen;
	// How often open phone sockets are checked against phones.json; tests shorten it.
	phoneSweepMs?: number;
	development?: boolean;
	// How long the chat API gathers change events before sending them; tests shorten it.
	apiFlushMs?: number;
	// How often an event stream is pinged and its phone checked; tests shorten it.
	apiHeartbeatMs?: number;
	// The most event streams open at once.
	apiMaxStreams?: number;
	apiMaxStreamsPerCaller?: number;
}

export interface Gateway {
	port: number;
	// The chat API's open event streams.
	countApiStreams: () => number;
	stop: () => void;
}

const createTextResponse = (
	status: number,
	body: string,
	headers: Record<string, string> = {},
): Response => {
	return new Response(body, {
		status,
		headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
	});
};

interface OpenSocketParams {
	request: Request;
	bunServer: Server<ClientData>;
	// null: nothing to connect to.
	dataFor: (phoneId: string | null, origin: string | null) => ClientData | null;
}

export const startGateway = (options: GatewayOptions): Gateway => {
	const { store, token } = options;
	// Known only once the server has its port. Origins are listed per check: tailscale.json can
	// appear while the server runs, and the page must load from it without a restart.
	let listenPort = options.port;
	const readOrigins = () => options.listAllowedOrigins(listenPort);

	const authorize = (request: Request): Authorization<Phone> => {
		const authorization = authorizeRequest(request, token, options.findPhone);

		if (authorization && authorization !== 'token') {
			options.recordPhoneSeen?.(
				authorization.id,
				deviceFromUserAgent(request.headers.get('user-agent')),
			);
		}

		return authorization;
	};

	// The chat API's callers: the page's cookie, or the same token or a phone key as a bearer.
	const authorizeApi = (request: Request): ApiCaller | null => {
		const bearer = readBearerKey(request);
		const authorization = bearer
			? authorizeKey(bearer, token, options.findPhone)
			: authorize(request);

		if (!authorization) {
			return null;
		}

		const phoneId = authorization === 'token' ? null : authorization.id;

		if (bearer && phoneId) {
			options.recordPhoneSeen?.(phoneId, deviceFromUserAgent(request.headers.get('user-agent')));
		}

		return { via: bearer ? 'bearer' : 'cookie', phoneId };
	};

	const chatApi = createChatApi({
		store,
		readOrigins,
		authorize: authorizeApi,
		isStillAuthorized: (caller) => !caller.phoneId || (options.hasPhone?.(caller.phoneId) ?? true),
		...(options.runCrew ? { runCrew: options.runCrew } : {}),
		...(options.os ? { os: options.os } : {}),
		...(options.firstRun ? { firstRun: options.firstRun } : {}),
		...(options.readClaude ? { readClaude: options.readClaude } : {}),
		...(options.push ? { push: options.push } : {}),
		...(options.apiFlushMs === undefined ? {} : { flushMs: options.apiFlushMs }),
		...(options.apiHeartbeatMs === undefined ? {} : { heartbeatMs: options.apiHeartbeatMs }),
		...(options.apiMaxStreams === undefined ? {} : { maxStreams: options.apiMaxStreams }),
		...(options.apiMaxStreamsPerCaller === undefined
			? {}
			: { maxStreamsPerCaller: options.apiMaxStreamsPerCaller }),
	});

	const phoneRoutes = createPhoneRoutes({
		// The app's page is Bun's bundle; asking our own / is the one way to get its built HTML.
		fetchAppHtml: () => fetch(`http://127.0.0.1:${listenPort}/`),
		cacheAppHtml: !options.development,
		findPhone: options.findPhone,
		recordPhoneSeen: options.recordPhoneSeen,
	});

	// A socket passes the checks a write does: the page's own origin, then its sign-in.
	const openSocket = ({ request, bunServer, dataFor }: OpenSocketParams): Response | undefined => {
		const origin = request.headers.get('origin');
		const authorization = authorize(request);
		const refusal = checkRequest({
			origin,
			origins: readOrigins(),
			isAuthorized: Boolean(authorization),
		});

		if (refusal) {
			log.warn('ws refused', { status: refusal.status, origin });

			return createTextResponse(refusal.status, refusal.text);
		}

		const phoneId = authorization && authorization !== 'token' ? authorization.id : null;
		const data = dataFor(phoneId, origin);

		if (!data) {
			return createTextResponse(404, 'not found');
		}

		if (bunServer.upgrade(request, { data })) {
			return undefined;
		}

		return createTextResponse(400, 'expected a WebSocket upgrade');
	};

	const server: Server<ClientData> = Bun.serve<ClientData>({
		hostname: '127.0.0.1',
		port: options.port,
		development: options.development ?? false,
		routes: {
			// One page: the browser's router picks the screen from the path, so a deep link or a refresh
			// lands where it was.
			'/': options.index,
			'/chat': options.index,
			'/chat/*': options.index,
			// Old addresses: the page puts the new one in their place (web/router.ts).
			'/setup': options.index,
			'/setup/*': options.index,
			'/voice': options.index,
			'/voice/*': options.index,
			'/os': options.index,
			'/os/*': options.index,
			'/api/crew': (request: Request) => {
				const { runCrew } = options;

				if (!runCrew) {
					return createTextResponse(503, 'crew is not available here');
				}

				const authorization = authorize(request);

				return handleCrewRequest({
					request,
					origins: readOrigins(),
					isAuthorized: Boolean(authorization),
					isPhone: Boolean(authorization && authorization !== 'token'),
					runCrew,
				});
			},
			// The chat API (src/api): domain reads, actions and the event stream, everything the page reads and does.
			[API_PREFIX]: (request: Request, bunServer: Server<ClientData>) =>
				chatApi.handle(request, bunServer),
			[`${API_PREFIX}/*`]: (request: Request, bunServer: Server<ClientData>) =>
				chatApi.handle(request, bunServer),
			'/api/attach': (request: Request) => {
				const { attachFile } = options;

				if (!attachFile) {
					return createTextResponse(503, 'attachments are not available here');
				}

				return handleAttachRequest({
					request,
					origins: readOrigins(),
					isAuthorized: Boolean(authorize(request)),
					attachFile,
				});
			},
			'/healthz': () => Response.json({ ok: true, ...options.readHealth() }),
			...phoneRoutes,
			'/whoami': (request: Request) =>
				authorize(request) ? Response.json({ ok: true }) : createTextResponse(401, 'unauthorized'),
			'/media': (request: Request) => {
				if (!authorize(request)) {
					log.warn('media unauthorized');

					return createTextResponse(401, 'unauthorized');
				}

				const name = new URL(request.url).searchParams.get('name') ?? '';
				const file = options.readMedia?.(name) ?? { ok: false, reason: 'missing' };

				if (!file.ok) {
					log.warn('media refused', { name, reason: file.reason });

					return createTextResponse(404, 'not found');
				}

				log.debug('media served', { name });

				// Named by content: the same name is always the same picture.
				return new Response(Bun.file(file.path), {
					headers: {
						'content-type': file.contentType,
						'cache-control': 'private, max-age=31536000, immutable',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			'/login': (request: Request) => {
				const provided = new URL(request.url).searchParams.get('token');

				if (!areTokensEqual(provided, token)) {
					log.warn('login refused');

					return createTextResponse(
						401,
						'This link is not valid. Run `crew` to print a fresh one.',
					);
				}

				// Redirect so the token leaves the address bar and browser history.
				return new Response(null, {
					status: 302,
					headers: {
						location: '/',
						'set-cookie': createSessionCookie(token, isSecureRequest(request)),
					},
				});
			},
			// A page of an earlier release left open: it reloads itself once a server with another id
			// answers here, where a refused socket would leave it reconnecting for good. Goes once nobody updates from 8.x's
			// Set up page any more.
			'/ws': (request: Request, bunServer: Server<ClientData>) =>
				openSocket({ request, bunServer, dataFor: () => ({ sessionId: null }) }),
			'/ws/os/:id': (request: Request, bunServer: Server<ClientData>) =>
				openSocket({
					request,
					bunServer,
					dataFor: (phoneId, origin) => {
						const sessionId = new URL(request.url).pathname.slice('/ws/os/'.length);

						return options.os?.mayConnect(sessionId, { phoneId, origin }) ? { sessionId } : null;
					},
				}),
		},
		fetch: () => createTextResponse(404, 'not found'),
		websocket: {
			open(socket: ServerWebSocket<ClientData>) {
				const { sessionId } = socket.data;

				if (sessionId === null) {
					socket.send(JSON.stringify({ type: 'snapshot', serverId: randomUUID(), state: null }));
					socket.close();

					return;
				}

				options.os?.socket.open(sessionId, socket);
			},
			message(socket, raw) {
				const { sessionId } = socket.data;

				if (sessionId === null) {
					return;
				}

				void options.os?.socket.message(
					sessionId,
					socket,
					typeof raw === 'string' ? raw : new Uint8Array(raw),
				);
			},
			close(socket) {
				if (socket.data.sessionId !== null) {
					options.os?.socket.close(socket.data.sessionId, socket);
				}
			},
		},
	});

	const port = server.port ?? options.port;

	listenPort = port;

	// A request is checked when it arrives, but a socket stays open: removing a phone must also end
	// the connections it already has. phones.json is cached by mtime, so a sweep costs one stat.
	const { hasPhone, push } = options;
	const sweep = hasPhone
		? setInterval(() => {
				chatApi.endRevoked();
				options.os?.endRevoked(hasPhone);
				push?.endRevoked();
			}, options.phoneSweepMs ?? PHONE_SWEEP_MS)
		: null;

	sweep?.unref();

	log.info('listening', { port, origins: readOrigins() });

	return {
		port,
		countApiStreams: chatApi.countStreams,
		stop: () => {
			if (sweep) {
				clearInterval(sweep);
			}

			chatApi.stop();
			server.stop(true);
		},
	};
};
