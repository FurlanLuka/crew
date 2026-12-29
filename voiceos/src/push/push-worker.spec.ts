// The worker as a phone runs it: the bytes crew serves, against a browser that is made up.
import { beforeAll, describe, expect, it } from 'bun:test';
import { createPhoneRoutes } from '../gateway/phone-page.js';
import { CHAT_HOME_PATH } from '../shared/chat-path.js';
import { TEST_TEXT, toPayload } from './push-message.js';

const ORIGIN = 'https://mac.tail.ts.net';
const routes = createPhoneRoutes as unknown as (options: object) => Record<string, () => Response>;

let source = '';

beforeAll(async () => {
	const response = routes({})['/push-worker.js']!();

	expect(response.headers.get('content-type')).toContain('text/javascript');
	expect(response.headers.get('cache-control')).toBe('no-cache');
	source = await response.text();
});

interface FakeWindow {
	url: string;
	visibilityState: string;
	isUncontrolled?: boolean;
	isGone?: boolean;
}

const run = (windows: FakeWindow[] = []) => {
	const handlers = new Map<string, (event: unknown) => void>();
	const shown: { title: string; options: Record<string, unknown> }[] = [];
	const did: string[] = [];
	const clients = windows.map((each, index) => ({
		...each,
		focus: async () => {
			if (each.isGone) {
				throw new TypeError('no such window');
			}

			did.push(`focus ${index}`);
		},
		navigate: async (url: string) => {
			did.push(`navigate ${index} ${url}`);
		},
	}));
	const self = {
		location: { origin: ORIGIN },
		addEventListener: (type: string, handler: (event: unknown) => void) =>
			handlers.set(type, handler),
		skipWaiting: () => did.push('skipWaiting'),
		registration: {
			showNotification: async (title: string, options: Record<string, unknown>) =>
				void shown.push({ title, options }),
		},
		clients: {
			claim: async () => void did.push('claim'),
			matchAll: async ({ includeUncontrolled }: { includeUncontrolled?: boolean }) =>
				clients.filter(({ isUncontrolled }) => includeUncontrolled || !isUncontrolled),
			openWindow: async (url: string) => void did.push(`open ${url}`),
		},
	};

	new Function('self', source)(self);

	const fire = async (type: string, event: object = {}) => {
		const waits: Promise<unknown>[] = [];

		handlers.get(type)?.({ ...event, waitUntil: (wait: Promise<unknown>) => waits.push(wait) });
		await Promise.all(waits);

		return waits.length;
	};

	const tap = (navigate: string) =>
		fire('notificationclick', {
			notification: { data: { navigate }, close: () => did.push('close') },
		});

	return { shown, did, fire, tap };
};

describe('a push', () => {
	it('→ shown as crew worded it, ringing again for a newer one of the same session', async () => {
		const { shown, fire } = run();
		// As crew writes it: the two files share no code.
		const payload = toPayload(
			{
				...TEST_TEXT,
				title: 'store-front/main needs you',
				path: '/chat/session/a/main',
				tag: 't1',
			},
			ORIGIN,
		);

		expect(await fire('push', { data: { json: () => JSON.parse(payload) } })).toBe(1);
		expect(shown).toEqual([
			{
				title: 'store-front/main needs you',
				options: {
					body: TEST_TEXT.body,
					tag: 't1',
					renotify: true,
					icon: '/icons/icon-192.png',
					data: { navigate: `${ORIGIN}/chat/session/a/main` },
				},
			},
		]);
	});

	it.each<[string, object]>([
		['nothing in it', { data: null }],
		[
			'words that are no JSON',
			{
				data: {
					json: () => {
						throw new SyntaxError('no');
					},
				},
			},
		],
		['another shape', { data: { json: () => ({}) } }],
	])('%s → still something shown', async (_name, event) => {
		const { shown, fire } = run();

		await fire('push', event);
		expect(shown).toMatchObject([
			{
				title: 'crew',
				options: { body: 'A session needs you.', data: { navigate: CHAT_HOME_PATH } },
			},
		]);
	});
});

describe('a tap', () => {
	const SESSION = `${ORIGIN}/chat/session/store-front%2Fmain`;

	it('crew closed → opened there', async () => {
		const { did, tap } = run();

		await tap(SESSION);
		expect(did).toEqual(['close', `open ${SESSION}`]);
	});

	it('crew open → the page on screen goes there', async () => {
		const { did, tap } = run([
			{ url: `${ORIGIN}/chat`, visibilityState: 'hidden' },
			{ url: `${ORIGIN}/chat`, visibilityState: 'visible' },
		]);

		await tap(SESSION);
		expect(did).toEqual(['close', 'focus 1', `navigate 1 ${SESSION}`]);
	});

	it('at that address already → loaded all the same: it may show another session since', async () => {
		const { did, tap } = run([{ url: SESSION, visibilityState: 'visible' }]);

		await tap(SESSION);
		expect(did).toEqual(['close', 'focus 0', `navigate 0 ${SESSION}`]);
	});

	it('a page that is not the worker’s, so cannot be moved → a new one', async () => {
		const { did, tap } = run([
			{ url: `${ORIGIN}/chat`, visibilityState: 'visible', isUncontrolled: true },
		]);

		await tap(SESSION);
		expect(did).toEqual(['close', `open ${SESSION}`]);
	});

	it('a page closed meanwhile → a new one', async () => {
		const { did, tap } = run([{ url: `${ORIGIN}/chat`, visibilityState: 'visible', isGone: true }]);

		await tap(SESSION);
		expect(did).toEqual(['close', `open ${SESSION}`]);
	});

	it('an address that is not crew’s → nowhere', async () => {
		const { did, tap } = run();

		await tap('https://evil.example/');
		expect(did).toEqual(['close']);
	});
});

it('a new version → in charge at once', async () => {
	const { did, fire } = run();

	await fire('install');
	await fire('activate');
	expect(did).toEqual(['skipWaiting', 'claim']);
});
