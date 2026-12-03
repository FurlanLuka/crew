// News for the Voice OS tab, posted to the generative-ui session server's announce endpoint with the
// server-only key, for the session id the page last sent. The hosted server may have announcements
// off (404): that is said once per session id and nothing is posted to it again, never a loop. A
// full queue (429) is tried once more after its Retry-After.
import type { AnnouncePriority, Announcement } from '@furlanluka/gen-ui-workspace/protocol';
import { createLogger } from '../log.js';

const log = createLogger('genui');

// The session server's limits on a body: an id up to 200 characters, one sentence up to 300.
const MAX_ID = 200;
const MAX_TEXT = 300;
const MAX_RETRY_AFTER_MS = 60_000;
const DEFAULT_RETRY_AFTER_MS = 5_000;

// The body gen-ui's announce endpoint takes, as its own protocol types it.
export type GenuiNews = Announcement;
export type NewsPriority = AnnouncePriority;

export type PostVerdict =
	| { kind: 'sent' }
	// No such session, or announcements are off: nothing more goes to this session id.
	| { kind: 'gone' }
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
	// Something posted now could land: the key is set and the session id is not one already gone.
	// Asked before any wording is paid for.
	isReady: () => boolean;
	post: (news: GenuiNews) => Promise<PostVerdict | null>;
}

interface CreateAnnouncePosterParams {
	url: string;
	// Read on every post: a key set while Voice OS runs is used from the next one.
	readKey: () => string | null;
	fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
	wait?: (ms: number) => Promise<void>;
}

export const createAnnouncePoster = ({
	url,
	readKey,
	fetchImpl = (input, init) => fetch(input, init),
	wait = (ms) => Bun.sleep(ms),
}: CreateAnnouncePosterParams): AnnouncePoster => {
	let sessionId: string | null = null;
	const gone = new Set<string>();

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
			sessionId = next;
		},
		isReady: () => Boolean(readKey() && sessionId && !gone.has(sessionId)),
		post: async (news) => {
			const key = readKey();
			const id = sessionId;

			if (!key || !id || gone.has(id)) {
				return null;
			}

			const body = toAnnounceBody(news);
			// The session it went to last: a retry may go to a newer one.
			let sentTo = id;
			let verdict = await send(id, key, body);

			if (verdict.kind === 'retry') {
				await wait(verdict.afterMs);

				// The wait can outlast the key (removed) or the session (a new tab posted its own): the
				// news goes where they point now, or nowhere.
				const keyNow = readKey();
				const idNow = sessionId;

				if (!keyNow || !idNow || gone.has(idNow)) {
					return null;
				}

				sentTo = idNow;
				verdict = await send(idNow, keyNow, body);
			}

			if (verdict.kind === 'sent') {
				log.info('announce posted', { news: body.id, priority: body.priority });
			} else if (verdict.kind === 'gone') {
				gone.add(sentTo);
				// The text is the developer's session's; only the news id and the status are logged.
				log.warn('announce refused: no such session, or announcements are off there', {
					status: 404,
					news: body.id,
				});
			} else if (verdict.kind === 'failed') {
				log.warn('announce failed', { status: verdict.status, news: body.id });
			} else if (verdict.kind === 'retry') {
				log.warn('announce dropped: the queue is still full', { news: body.id });
			}

			return verdict;
		},
	};
};
