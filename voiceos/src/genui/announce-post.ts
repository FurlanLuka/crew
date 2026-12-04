// News for the Voice OS tab, posted to the generative-ui session server's announce endpoint with the
// server-only key, for the session id the page last sent. The hosted server may have announcements
// off (404): that is said once per session id and nothing is posted to it again, never a loop. A
// key it refuses (401/403) is said once and nothing more is worded or posted until the key changes.
// A full queue (429) is tried once more after its Retry-After.
import type { AnnouncePriority, Announcement } from '@furlanluka/gen-ui-workspace/protocol';
import { createLogger } from '../log.js';

const log = createLogger('genui');

// The session server's limits on a body: an id up to 200 characters, one sentence up to 300.
const MAX_ID = 200;
const MAX_TEXT = 300;
const MAX_RETRY_AFTER_MS = 60_000;
const DEFAULT_RETRY_AFTER_MS = 5_000;
// The page posts its session id when it loads, every half hour and when it is looked at again: one
// not posted again in this long belongs to a tab long closed, so news stops going to it.
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

// The body gen-ui's announce endpoint takes, as its own protocol types it.
export type GenuiNews = Announcement;
export type NewsPriority = AnnouncePriority;

export type PostVerdict =
	| { kind: 'sent' }
	// No such session, or announcements are off: nothing more goes to this session id.
	| { kind: 'gone' }
	// The key is refused: nothing more goes out until it changes.
	| { kind: 'unauthorized'; status: number }
	| { kind: 'retry'; afterMs: number }
	| { kind: 'failed'; status: number };

const clip = (value: string, max: number): string =>
	value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

// The body as the session server takes it: every limit applied here, so a long line is cut, never
// refused.
export const toAnnounceBody = (news: GenuiNews): GenuiNews => ({
	...news,
	id: news.id.slice(0, MAX_ID),
	text: clip(news.text.replace(/\s+/g, ' ').trim(), MAX_TEXT),
});

export const readVerdict = (status: number, retryAfter: string | null): PostVerdict => {
	if (status === 200 || status === 202) {
		return { kind: 'sent' };
	}

	if (status === 404) {
		return { kind: 'gone' };
	}

	if (status === 401 || status === 403) {
		return { kind: 'unauthorized', status };
	}

	if (status === 429) {
		const seconds = Number(retryAfter);
		const afterMs =
			Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_RETRY_AFTER_MS;

		return { kind: 'retry', afterMs: Math.min(afterMs, MAX_RETRY_AFTER_MS) };
	}

	return { kind: 'failed', status };
};

// There is one news target: the session id the last browser posted. A second browser on the tab
// takes it over, as gen-ui's own second tab takes the session over.
export interface AnnouncePoster {
	// The page's current session id; a new one is posted to even after the last one was gone.
	setSession: (sessionId: string) => void;
	// Something posted now could land: the key is set and not one refused, and the session id is
	// recent and not one already gone. Asked before any wording is paid for.
	isReady: () => boolean;
	post: (news: GenuiNews) => Promise<PostVerdict | null>;
}

interface CreateAnnouncePosterParams {
	url: string;
	// Read on every post: a key set while Voice OS runs is used from the next one.
	readKey: () => string | null;
	fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
	wait?: (ms: number) => Promise<void>;
	now?: () => number;
}

export const createAnnouncePoster = ({
	url,
	readKey,
	fetchImpl = (input, init) => fetch(input, init),
	wait = (ms) => Bun.sleep(ms),
	now = () => Date.now(),
}: CreateAnnouncePosterParams): AnnouncePoster => {
	let session: { id: string; at: number } | null = null;
	const gone = new Set<string>();
	// The key the server refused: kept, never logged, only compared to the one read now.
	let refusedKey: string | null = null;

	const readTarget = (): { key: string; id: string } | null => {
		const key = readKey();

		if (session && now() - session.at >= SESSION_TTL_MS) {
			session = null;
		}

		if (!key || key === refusedKey || !session || gone.has(session.id)) {
			return null;
		}

		return { key, id: session.id };
	};

	const send = async (id: string, key: string, body: GenuiNews): Promise<PostVerdict> => {
		try {
			const response = await fetchImpl(`${url}/sessions/${encodeURIComponent(id)}/announce`, {
				method: 'POST',
				headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(10_000),
			});

			return readVerdict(response.status, response.headers.get('retry-after'));
		} catch (error) {
			log.warn('announce did not answer', { error: String(error) });

			return { kind: 'failed', status: 0 };
		}
	};

	return {
		// The id opens the tab's workspace: it is never logged.
		setSession: (next) => {
			session = { id: next, at: now() };
		},
		isReady: () => readTarget() !== null,
		post: async (news) => {
			const target = readTarget();

			if (!target) {
				return null;
			}

			const body = toAnnounceBody(news);
			// Where it went last: a retry may go to a newer session, with a newer key.
			let sentTo = target;
			let verdict = await send(target.id, target.key, body);

			if (verdict.kind === 'retry') {
				await wait(verdict.afterMs);

				// The wait can outlast the key (removed) or the session (a new tab posted its own): the
				// news goes where they point now, or nowhere.
				const targetNow = readTarget();

				if (!targetNow) {
					return null;
				}

				sentTo = targetNow;
				verdict = await send(targetNow.id, targetNow.key, body);
			}

			if (verdict.kind === 'sent') {
				log.info('announce posted', { news: body.id, priority: body.priority });
			} else if (verdict.kind === 'gone') {
				gone.add(sentTo.id);
				// The text is the developer's session's; only the news id and the status are logged.
				log.warn('announce refused: no such session, or announcements are off there', {
					status: 404,
					news: body.id,
				});
			} else if (verdict.kind === 'unauthorized') {
				refusedKey = sentTo.key;
				log.warn(
					'announce refused: the announce key is not accepted; nothing more until it changes',
					{
						status: verdict.status,
						news: body.id,
					},
				);
			} else if (verdict.kind === 'failed') {
				log.warn('announce failed', { status: verdict.status, news: body.id });
			} else if (verdict.kind === 'retry') {
				log.warn('announce dropped: the queue is still full', { news: body.id });
			}

			return verdict;
		},
	};
};
