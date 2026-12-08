// GET /api/v1/events: the change events of events.ts as server-sent events. Each input's events are
// gathered for a moment and sent once each, to every stream opened before that input; a stream that
// cannot keep up, fails a write or loses its phone is ended and dropped, and a diff that throws is
// logged, never thrown into store.dispatch.
import { createLogger } from '../log.js';
import type { Store } from '../state/store.js';
import { dedupeEvents, diffStates } from './events.js';
import type { ApiEvent } from './schema.js';

const log = createLogger('api');

// Events are gathered this long and sent once each: a turn's text deltas are one change, not hundreds.
const FLUSH_MS = 100;
// A comment line this often keeps proxies from closing a quiet stream, and checks a phone's key.
const HEARTBEAT_MS = 15_000;
const MAX_STREAMS = 32;
// Per caller (a phone, or the main token): one device's tabs never take every stream. Past it a
// stream of the caller's that looks dead is ended for the new one: a phone that lost its network
// leaves its streams half open, and refusing would lock it out until they time out. A live one is
// never ended for it: every desktop tab is the same caller, and a tab whose stream was ended opens
// another, which would end the next tab's, round and round.
const MAX_STREAMS_PER_CALLER = 8;
// What a stream may hold unread before it counts as gone: a client that stopped reading.
const MAX_QUEUED_BYTES = 256 * 1024;

// Bun's server, as far as an event stream needs it.
export interface StreamServer {
	timeout: (request: Request, seconds: number) => void;
}

export interface StreamCaller {
	phoneId: string | null;
}

interface StreamClient {
	caller: StreamCaller;
	// The state's seq at its hello: anything from before it is in the state it fetches.
	helloSeq: number;
	write: (chunk: string) => boolean;
	end: () => void;
	// Nothing was read from it since its last heartbeat, though bytes were waiting then.
	looksDead: () => boolean;
}

interface PendingEvent {
	seq: number;
	event: ApiEvent;
}

interface CreateEventHubOptions {
	store: Store;
	isStillAuthorized: (caller: StreamCaller) => boolean;
	flushMs?: number;
	heartbeatMs?: number;
	maxStreams?: number;
	maxStreamsPerCaller?: number;
}

interface OpenStreamParams {
	request: Request;
	caller: StreamCaller;
	server?: StreamServer;
}

interface EventHub {
	// null: as many streams are open as the hub takes, or the caller is at its own cap with every
	// stream of its alive. One that looks dead is ended for the new one instead.
	open: (params: OpenStreamParams) => Response | null;
	count: () => number;
	// Ends the streams of callers no longer allowed (a phone removed): run when phones.json is read.
	endRevoked: () => void;
	stop: () => void;
}

const callerKey = (caller: StreamCaller): string => caller.phoneId ?? 'token';

const toChunk = (events: ApiEvent[]): string =>
	events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');

export const createEventHub = (options: CreateEventHubOptions): EventHub => {
	const { store } = options;
	const streams = new Set<StreamClient>();
	let pending: PendingEvent[] = [];
	let flushTimer: ReturnType<typeof setTimeout> | null = null;
	let previous = store.state;

	const flush = () => {
		flushTimer = null;

		const batch = pending;

		pending = [];

		for (const stream of [...streams]) {
			const events = dedupeEvents(
				batch.filter(({ seq }) => seq > stream.helloSeq).map(({ event }) => event),
			);

			if (events.length > 0) {
				stream.write(toChunk(events));
			}
		}

		log.debug('events sent', { count: batch.length, streams: streams.size });
	};

	const unsubscribe = store.subscribe((stamped, state) => {
		const before = previous;

		previous = state;

		if (streams.size === 0) {
			return;
		}

		try {
			for (const event of diffStates(before, state)) {
				pending.push({ seq: stamped.seq, event });
			}
		} catch (error) {
			log.error('events diff failed', { input: stamped.input.type, error: String(error) });

			return;
		}

		if (pending.length > 0) {
			flushTimer ??= setTimeout(flush, options.flushMs ?? FLUSH_MS);
		}
	});

	const open = ({ request, caller, server }: OpenStreamParams): Response | null => {
		const key = callerKey(caller);
		// In the order they opened: a Set keeps insertion order.
		const ofCaller = [...streams].filter((stream) => callerKey(stream.caller) === key);
		const over = ofCaller.length - (options.maxStreamsPerCaller ?? MAX_STREAMS_PER_CALLER) + 1;
		const evicted = ofCaller.filter((stream) => stream.looksDead()).slice(0, Math.max(0, over));

		if (over > evicted.length) {
			log.warn('event stream refused: the caller has its cap open, all alive', {
				phone: caller.phoneId,
			});

			return null;
		}

		for (const stream of evicted) {
			log.info('event stream replaced by a newer one', { phone: caller.phoneId });
			stream.end();
		}

		if (streams.size >= (options.maxStreams ?? MAX_STREAMS)) {
			return null;
		}

		// Bun closes a connection idle for 10 s by default: an event stream is idle by nature.
		server?.timeout(request, 0);

		const encoder = new TextEncoder();
		// What it was handed and how much of it was read by the last heartbeat: the queue's free room
		// says how much still waits.
		let writtenBytes = 0;
		let readAtBeat: number | null = null;
		let heartbeat: ReturnType<typeof setInterval> | null = null;
		let client: StreamClient | null = null;

		const drop = (why: string) => {
			if (!client) {
				return;
			}

			streams.delete(client);
			client = null;

			if (heartbeat) {
				clearInterval(heartbeat);
			}

			log.info('event stream closed', { why, phone: caller.phoneId, streams: streams.size });
		};

		const body = new ReadableStream<Uint8Array>(
			{
				start(controller) {
					const end = () => {
						drop('ended');

						try {
							controller.close();
						} catch {
							// Already closed or errored by the client going away.
						}
					};

					const unread = (): number =>
						MAX_QUEUED_BYTES - Math.max(0, controller.desiredSize ?? MAX_QUEUED_BYTES);

					const looksDead = (): boolean =>
						readAtBeat !== null && writtenBytes - unread() === readAtBeat;

					const write = (chunk: string): boolean => {
						if (controller.desiredSize !== null && controller.desiredSize <= 0) {
							log.warn('event stream too far behind', { phone: caller.phoneId });
							end();

							return false;
						}

						try {
							const bytes = encoder.encode(chunk);

							controller.enqueue(bytes);
							writtenBytes += bytes.byteLength;

							return true;
						} catch (error) {
							log.warn('event stream write failed', { error: String(error) });
							drop('write failed');

							return false;
						}
					};

					const opened: StreamClient = {
						caller,
						helloSeq: store.state.seq,
						write,
						end,
						looksDead,
					};

					client = opened;
					streams.add(opened);
					write(`retry: 2000\n${toChunk([{ type: 'hello', seq: opened.helloSeq }])}`);
					heartbeat = setInterval(() => {
						if (!options.isStillAuthorized(caller)) {
							log.info('event stream revoked', { phone: caller.phoneId });
							end();

							return;
						}

						// Kept only while bytes wait: a stream read to the end is alive whatever comes next.
						readAtBeat = unread() > 0 ? writtenBytes - unread() : null;
						write(': ping\n\n');
					}, options.heartbeatMs ?? HEARTBEAT_MS);
					heartbeat.unref?.();
					log.info('event stream opened', { phone: caller.phoneId, streams: streams.size });
				},
				cancel: () => drop('cancelled'),
			},
			new ByteLengthQueuingStrategy({ highWaterMark: MAX_QUEUED_BYTES }),
		);

		request.signal.addEventListener('abort', () => drop('aborted'));

		return new Response(body, {
			headers: {
				'content-type': 'text/event-stream; charset=utf-8',
				'cache-control': 'no-store',
				'x-accel-buffering': 'no',
			},
		});
	};

	const endRevoked = () => {
		for (const stream of [...streams]) {
			if (!options.isStillAuthorized(stream.caller)) {
				log.info('event stream revoked', { phone: stream.caller.phoneId });
				stream.end();
			}
		}
	};

	return {
		open,
		count: () => streams.size,
		endRevoked,
		stop: () => {
			unsubscribe();

			if (flushTimer) {
				clearTimeout(flushTimer);
			}

			for (const stream of [...streams]) {
				stream.end();
			}
		},
	};
};
