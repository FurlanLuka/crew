// Chat's one door to its data: the chat API's reads, its actions, and its event stream.
// Nothing here reads the page's State snapshot or its WebSocket. Each read is cached by key; an event
// refetches the keys something on screen wants, and marks the others stale for the next look. Every
// read of a key is numbered: an older one landing after a newer one changes nothing, and one that
// started before an event about its key is kept but never counted fresh.
import { z } from 'zod';
import {
	API_PREFIX,
	type ApiEvent,
	acceptedSchema,
	apiErrorSchema,
	apiEventSchema,
	startedSessionSchema,
} from '../../api/schema.js';
import {
	type Entry,
	type ResourceData,
	type ResourceKey,
	failLoading,
	finishLoading,
	keyId,
	keysToRefetch,
	pathOf,
	schemaOf,
	startLoading,
} from './cache.js';
import {
	type ConnectionSignal,
	type StreamStatus,
	nextConnection,
	retryDelay,
} from './connection.js';

export type ActResult =
	// ref: the session a request made.
	| { ok: true; isQueued: boolean; ref?: string }
	| { ok: false; status: number; code: string; message: string };

export type HttpMethod = 'GET' | 'POST' | 'DELETE';

export interface OsClient {
	start: () => void;
	stop: () => void;
	readStatus: () => StreamStatus;
	readEntry: (key: ResourceKey) => Entry | undefined;
	// Keeps the key fresh while something shows it; the returned function lets it go.
	want: (key: ResourceKey) => () => void;
	refetch: (key: ResourceKey) => void;
	// A read again unless one is already on its way: a poll never queues behind itself.
	refresh: (key: ResourceKey) => void;
	act: (method: HttpMethod, path: string, body?: unknown) => Promise<ActResult>;
	// A fresh read into the cache, for a tool's loader: it resolves with the data, or throws what the
	// API refused, so a pane that cannot load says why.
	load: <K extends ResourceKey>(key: K) => Promise<ResourceData[K['kind']]>;
	// A read outside the cache: an older page of a stream, which no event changes.
	read: <T>(path: string, schema: z.ZodType<T>) => Promise<T>;
	// A file for a session's next words, through the page's own upload; null when it was taken.
	upload: (ref: string, file: File) => Promise<string | null>;
	subscribe: (listener: () => void) => () => void;
}

interface CreateOsClientOptions {
	base?: string;
	fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
	createEventSource?: (url: string) => EventSource;
	// Events arriving together are read once: a burst refetches each key once.
	gatherMs?: number;
	// How often a sidebar row reads a conversation that streams: each row is a read of its own, and only
	// its last words show.
	rowMs?: number;
	// How long to wait before the next try at a stream the browser gave up on.
	retryDelay?: (attempt: number) => number;
}

const readJson = async (response: Response): Promise<unknown> => {
	try {
		return await response.json();
	} catch {
		return null;
	}
};

export const toFailure = async (response: Response): Promise<Extract<ActResult, { ok: false }>> => {
	const parsed = apiErrorSchema.safeParse(await readJson(response));

	return parsed.success
		? { ok: false, status: response.status, ...parsed.data.error }
		: {
				ok: false,
				status: response.status,
				code: 'INTERNAL',
				message: `failed (${response.status})`,
			};
};

class ReadFailure extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

export const createOsClient = ({
	base = API_PREFIX,
	fetchImpl = (input, init) => fetch(input, init),
	createEventSource = (url) => new EventSource(url),
	gatherMs = 30,
	rowMs = 1000,
	retryDelay: delayFor = retryDelay,
}: CreateOsClientOptions = {}): OsClient => {
	const entries = new Map<string, Entry>();
	// Every key read so far, by its id: an event marks the ones nothing shows stale.
	const known = new Map<string, ResourceKey>();
	const wanted = new Map<string, { key: ResourceKey; count: number }>();
	// Read since the stream's last hello and untouched by an event since.
	const fresh = new Set<string>();
	const inFlight = new Set<string>();
	// An event landed while its read was on the way: read it once more when that one is back.
	const again = new Set<string>();
	// Reads are numbered in the order they start: per key, the newest landed and the newest started
	// before an event about it.
	let readCount = 0;
	const landed = new Map<string, number>();
	const touched = new Map<string, number>();
	const listeners = new Set<() => void>();
	let status: StreamStatus = 'connecting';
	let source: EventSource | null = null;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;
	let gatherTimer: ReturnType<typeof setTimeout> | null = null;
	let gathered: ApiEvent[] = [];
	const rowTimers = new Map<string, ReturnType<typeof setTimeout>>();
	let attempts = 0;
	let isStopped = true;

	const notify = (): void => {
		for (const listener of listeners) {
			listener();
		}
	};

	const signal = (next: ConnectionSignal): void => {
		const moved = nextConnection(status, next);

		if (moved !== status) {
			status = moved;
			notify();
		}
	};

	const read = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
		const response = await fetchImpl(`${base}${path}`, { credentials: 'same-origin' });

		if (!response.ok) {
			const failure = await toFailure(response);

			if (response.status === 401) {
				signal('unauthorized');
			}

			throw new ReadFailure(failure.status, failure.code, failure.message);
		}

		const parsed = schema.safeParse(await readJson(response));

		if (!parsed.success) {
			throw new ReadFailure(
				response.status,
				'INVALID_REPLY',
				"crew's server answered something else",
			);
		}

		return parsed.data;
	};

	// A read's answer, kept unless a newer read of its key has landed already.
	const land = (id: string, count: number, entry: () => Entry): boolean => {
		if (count < (landed.get(id) ?? 0)) {
			return false;
		}

		landed.set(id, count);
		entries.set(id, entry());

		if (count > (touched.get(id) ?? 0)) {
			fresh.add(id);
		} else {
			fresh.delete(id);
		}

		return true;
	};

	const failureOf = (error: unknown): ReadFailure =>
		error instanceof ReadFailure
			? error
			: new ReadFailure(0, 'UNREACHABLE', "crew's server did not answer");

	const load = (key: ResourceKey): void => {
		const id = keyId(key);

		if (inFlight.has(id)) {
			again.add(id);

			return;
		}

		readCount += 1;
		const count = readCount;

		inFlight.add(id);
		known.set(id, key);
		// Counted as read already: a want meanwhile waits for this one rather than starting another.
		fresh.add(id);
		entries.set(id, startLoading(entries.get(id)));
		notify();

		void read(pathOf(key), schemaOf(key))
			.then((data) => land(id, count, () => finishLoading(data)))
			.catch((error: unknown) => {
				const failure = failureOf(error);

				land(id, count, () => failLoading(entries.get(id), failure.code, failure.message));
			})
			.finally(() => {
				inFlight.delete(id);
				notify();

				if (again.delete(id) && wanted.has(id)) {
					load(key);
				}
			});
	};

	const loadRowLater = (key: ResourceKey): void => {
		const id = keyId(key);

		if (rowTimers.has(id)) {
			return;
		}

		rowTimers.set(
			id,
			setTimeout(() => {
				rowTimers.delete(id);

				// Read since for something else, or off the screen: a next look reads it.
				if (wanted.has(id) && !fresh.has(id)) {
					load(key);
				}
			}, rowMs),
		);
	};

	const flush = (): void => {
		gatherTimer = null;
		const events = gathered;

		gathered = [];

		for (const key of keysToRefetch(events, [...known.values()])) {
			fresh.delete(keyId(key));
			// A read on its way now started before this change: what it brings is not fresh.
			touched.set(keyId(key), readCount);
		}

		const shown = [...wanted.values()].map((each) => each.key);
		const changes = events.filter((event) => event.type !== 'session_streamed');
		const changed = new Set(keysToRefetch(changes, shown).map(keyId));

		for (const key of keysToRefetch(events, shown)) {
			if (key.kind === 'session' && key.limit !== undefined && !changed.has(keyId(key))) {
				loadRowLater(key);
			} else {
				load(key);
			}
		}
	};

	const hear = (event: ApiEvent): void => {
		if (event.type === 'hello') {
			attempts = 0;
			signal('hello');
		}

		gathered.push(event);
		gatherTimer ??= setTimeout(flush, gatherMs);
	};

	const connect = (): void => {
		source = createEventSource(`${base}/events`);

		source.onmessage = (message: MessageEvent<string>) => {
			let raw: unknown;

			try {
				raw = JSON.parse(message.data);
			} catch {
				return;
			}

			// A kind this page does not know is skipped: new ones come without a version bump.
			const parsed = apiEventSchema.safeParse(raw);

			if (parsed.success) {
				hear(parsed.data);
			}
		};

		source.onerror = () => {
			signal('dropped');

			// The browser retries a dropped stream itself; one it closed (a refusal) is ours to retry.
			if (source?.readyState === 2 && !isStopped) {
				source.close();
				source = null;
				retryTimer = setTimeout(() => {
					retryTimer = null;
					// A read says whether the page is still signed in before the stream is tried again.
					void read('/machines', z.unknown())
						.catch(() => undefined)
						.finally(() => {
							if (!isStopped && status !== 'unauthorized') {
								connect();
							}
						});
				}, delayFor(attempts));
				attempts += 1;
			}
		};
	};

	return {
		start: () => {
			if (!isStopped) {
				return;
			}

			isStopped = false;
			connect();
		},
		stop: () => {
			isStopped = true;
			source?.close();
			source = null;
			// The next start connects afresh: a status or a retry count from before says nothing then.
			status = 'connecting';
			attempts = 0;

			if (retryTimer) {
				clearTimeout(retryTimer);
				retryTimer = null;
			}

			if (gatherTimer) {
				clearTimeout(gatherTimer);
				gatherTimer = null;
			}

			gathered = [];

			for (const timer of rowTimers.values()) {
				clearTimeout(timer);
			}

			rowTimers.clear();
		},
		readStatus: () => status,
		readEntry: (key) => entries.get(keyId(key)),
		want: (key) => {
			const id = keyId(key);
			const held = wanted.get(id);

			wanted.set(id, { key, count: (held?.count ?? 0) + 1 });

			if (!fresh.has(id) && !inFlight.has(id)) {
				load(key);
			}

			return () => {
				const now = wanted.get(id);

				if (!now) {
					return;
				}

				if (now.count <= 1) {
					wanted.delete(id);
				} else {
					wanted.set(id, { key, count: now.count - 1 });
				}
			};
		},
		refetch: load,
		load: async <K extends ResourceKey>(key: K) => {
			const id = keyId(key);

			readCount += 1;
			const count = readCount;

			known.set(id, key);

			const data = (await read(pathOf(key), schemaOf(key))) as ResourceData[K['kind']];

			if (land(id, count, () => finishLoading(data))) {
				notify();
			}

			return data;
		},
		refresh: (key) => {
			if (!inFlight.has(keyId(key))) {
				load(key);
			}
		},
		act: async (method, path, body) => {
			try {
				const response = await fetchImpl(`${base}${path}`, {
					method,
					credentials: 'same-origin',
					...(body === undefined
						? {}
						: { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
				});

				if (!response.ok) {
					if (response.status === 401) {
						signal('unauthorized');
					}

					return await toFailure(response);
				}

				const reply = await readJson(response);
				const accepted = acceptedSchema.safeParse(reply);
				const started = startedSessionSchema.safeParse(reply);

				return {
					ok: true,
					isQueued: accepted.success && accepted.data.queued === true,
					...(started.success ? { ref: started.data.ref } : {}),
				};
			} catch {
				return {
					ok: false,
					status: 0,
					code: 'UNREACHABLE',
					message: "crew's server did not answer.",
				};
			}
		},
		read,
		upload: async (ref, file) => {
			try {
				const response = await fetchImpl(`/api/attach?${new URLSearchParams({ ref }).toString()}`, {
					method: 'POST',
					credentials: 'same-origin',
					headers: {
						'content-type': file.type || 'application/octet-stream',
						// A header carries Latin-1 only; the server decodes it.
						'x-file-name': encodeURIComponent(file.name || 'pasted'),
					},
					body: file,
				});

				if (response.ok) {
					return null;
				}

				const body = (await readJson(response)) as { error?: unknown } | null;

				return typeof body?.error === 'string' ? body.error : `failed (${response.status})`;
			} catch {
				return "crew's server did not answer.";
			}
		},
		subscribe: (listener) => {
			listeners.add(listener);

			return () => listeners.delete(listener);
		},
	};
};
