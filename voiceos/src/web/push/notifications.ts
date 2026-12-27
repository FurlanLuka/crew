// This phone's notifications: the browser's own subscription, and crew's copy of it. The two are
// brought together each time the app opens, since either may have lost its half.
import type { z } from 'zod';
import { API_PREFIX, acceptedSchema, type ApiPush, pushSchema } from '../../api/schema.js';
import { clientLog } from '../client-log.js';
import { toFailure } from '../os/client.js';
import { isStandalone } from '../os/use-install.js';
import { readPlatform } from '../phone.js';
import { type BrowserFacts, keyOf } from './notification-state.js';

const WORKER = '/push-worker.js';
const WISH = 'crew.notifications';
const FINISHED = 'crew.notificationsFinished';
// A browser's push service may never answer: the next press must not wait for it.
const TURN_MS = 20_000;
// Turning off needs only one of the two: neither may keep the other's answer waiting for long.
const HALF_MS = 5_000;

export const readFacts = (): BrowserFacts => ({
	platform: readPlatform(navigator.userAgent, navigator.maxTouchPoints),
	isStandalone: isStandalone(),
	isSecure: window.isSecureContext,
	hasPush: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
	permission: 'Notification' in window ? Notification.permission : 'default',
});

// What crew refused, in words the page can show.
export class RefusedByCrew extends Error {}

export class UntrustedAddress extends Error {}

const ask = async <T>(
	schema: z.ZodType<T>,
	method: 'GET' | 'POST' | 'DELETE',
	{ path = '', body, signal }: { path?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> => {
	const response = await fetch(`${API_PREFIX}/push${path}`, {
		method,
		...(signal ? { signal } : {}),
		...(body === undefined
			? {}
			: { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
	});

	if (!response.ok) {
		throw new RefusedByCrew((await toFailure(response)).message);
	}

	return schema.parse(await response.json());
};

export const readPush = (signal?: AbortSignal): Promise<ApiPush> =>
	ask(pushSchema, 'GET', signal ? { signal } : {});

const findSubscription = async (): Promise<PushSubscription | null> => {
	const registration = await navigator.serviceWorker.getRegistration('/');

	return (await registration?.pushManager.getSubscription()) ?? null;
};

const register = async (): Promise<PushManager> => {
	try {
		await navigator.serviceWorker.register(WORKER, { scope: '/' });
	} catch (error) {
		// The page opened past a certificate warning: a browser runs no worker from such an address.
		throw error instanceof DOMException && error.name === 'SecurityError'
			? new UntrustedAddress()
			: error;
	}

	return (await navigator.serviceWorker.ready).pushManager;
};

const subscribe = async (
	{ publicKey, mine }: ApiPush,
	signal: AbortSignal,
): Promise<PushSubscription> => {
	const pushManager = await register();
	const kept = await pushManager.getSubscription();
	const key = keyOf(kept?.options.applicationServerKey);

	// One crew does not know may be one its push service gave up, which the browser never hears.
	if (kept && mine && (key === null || key === publicKey)) {
		return kept;
	}

	signal.throwIfAborted();
	// Made for other keys of crew's, nothing sent now would reach it, and a new one is refused beside it.
	await kept?.unsubscribe();
	signal.throwIfAborted();

	return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
};

// What the person last pressed here. Under WISH it says which way to mend when a half is missing or
// left over; under FINISHED, what a new subscription starts with.
type Wish = 'on' | 'off';

const readKept = (key: string): Wish | null => {
	try {
		const wish = localStorage.getItem(key);

		return wish === 'on' || wish === 'off' ? wish : null;
	} catch {
		return null;
	}
};

const keepWish = (key: string, wish: Wish): void => {
	try {
		localStorage.setItem(key, wish);
	} catch {
		// Blocked storage: the halves that are there decide alone.
	}
};

const tellCrew = async (push: ApiPush, signal: AbortSignal): Promise<ApiPush> => {
	const subscription = await subscribe(push, signal);

	signal.throwIfAborted();
	const { endpoint, keys } = subscription.toJSON();

	return ask(pushSchema, 'POST', {
		signal,
		body: {
			endpoint,
			p256dh: keys?.p256dh,
			auth: keys?.auth,
			// As crew had it, or as it was here if crew lost it: said each time, since crew may forget this
			// phone while it subscribes.
			wantsFinished: push.mine?.wantsFinished ?? readKept(FINISHED) === 'on',
		},
	});
};

let last: Promise<unknown> = Promise.resolve();

// One change of the two halves at a time: a mend under way would undo a press. One given up on changes
// nothing more, whenever the browser answers it: the signal says so.
const inTurn = <T>(act: (signal: AbortSignal) => Promise<T>): Promise<T> => {
	const run = () => {
		const givenUp = new AbortController();

		return Promise.race([
			act(givenUp.signal),
			new Promise<never>((_resolve, reject) => {
				setTimeout(() => {
					const error = new Error('took too long');

					givenUp.abort(error);
					reject(error);
				}, TURN_MS);
			}),
		]);
	};

	const turn = last.then(run, run);

	last = turn;

	return turn;
};

// Called straight from the tap: a browser asks only then, and an iPhone counts any wait before it as
// too late.
export const turnOn = async (): Promise<ApiPush | 'not_allowed'> => {
	const permission = await Notification.requestPermission();

	clientLog('info', 'push', 'permission asked', { permission });

	if (permission !== 'granted') {
		return 'not_allowed';
	}

	return inTurn(async (signal) => {
		keepWish(WISH, 'on');
		const push = await tellCrew(await readPush(signal), signal);

		clientLog('info', 'push', 'turned on');

		return push;
	});
};

const dropSubscription = async (signal: AbortSignal): Promise<void> => {
	const subscription = await findSubscription();

	signal.throwIfAborted();
	await subscription?.unsubscribe();
};

// With either half gone nothing rings any more: a phone out of crew's reach can still turn them off. The
// half left over goes when crew is next opened.
const takeAway = async (signal: AbortSignal): Promise<void> => {
	const late = new AbortController();
	const stop = () => late.abort(new Error('took too long'));
	const isLate = new Promise<never>((_resolve, reject) => {
		late.signal.addEventListener('abort', () => reject(late.signal.reason));
	});

	signal.addEventListener('abort', stop);
	setTimeout(stop, HALF_MS);

	const [crews, browsers] = await Promise.allSettled([
		ask(pushSchema, 'DELETE', { signal: late.signal }),
		Promise.race([dropSubscription(late.signal), isLate]),
	]);

	if (crews.status === 'rejected' && browsers.status === 'rejected') {
		throw crews.reason;
	}
};

export const turnOff = (): Promise<void> =>
	inTurn(async (signal) => {
		keepWish(WISH, 'off');
		await takeAway(signal);

		clientLog('info', 'push', 'turned off');
	});

export const saveWantsFinished = (wantsFinished: boolean): Promise<ApiPush> =>
	inTurn(async (signal) => {
		const push = await ask(pushSchema, 'POST', {
			path: '/settings',
			body: { wantsFinished },
			signal,
		});

		keepWish(FINISHED, wantsFinished ? 'on' : 'off');

		return push;
	});

export const sendTest = async (): Promise<void> => {
	await ask(acceptedSchema, 'POST', { path: '/test' });
};

const mend = async (signal: AbortSignal): Promise<ApiPush> => {
	const push = await readPush(signal);
	const { hasPush, permission } = readFacts();

	// An answer to the last press may never have come.
	if (push.mine) {
		keepWish(FINISHED, push.mine.wantsFinished ? 'on' : 'off');
	}

	if (!hasPush || permission !== 'granted') {
		return push;
	}

	const wish = readKept(WISH);
	const isLeft = push.mine !== null || (await findSubscription()) !== null;

	if (wish === 'off') {
		if (isLeft) {
			await takeAway(signal);
		}

		return { ...push, mine: null };
	}

	return isLeft || wish === 'on' ? tellCrew(push, signal) : push;
};

// Where this phone stands when mending failed: on only with both halves there.
export const readStanding = (): Promise<ApiPush> =>
	inTurn(async (signal) => {
		const push = await readPush(signal);

		return !readFacts().hasPush || (await findSubscription()) ? push : { ...push, mine: null };
	});

let mending: Promise<ApiPush> | null = null;

// Only for a phone that had them on: it never asks for anything. One at a time, however many cards ask.
export const bringTogether = (): Promise<ApiPush> => {
	mending ??= inTurn(mend).finally(() => {
		mending = null;
	});

	return mending;
};

// Opened, so what they said is known.
export const clearShown = async (): Promise<void> => {
	if (!('serviceWorker' in navigator)) {
		return;
	}

	const registration = await navigator.serviceWorker.getRegistration('/');

	for (const notification of (await registration?.getNotifications()) ?? []) {
		notification.close();
	}
};
