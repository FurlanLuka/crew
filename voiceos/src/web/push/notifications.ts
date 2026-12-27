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
const TURNED_OFF = 'crew.notificationsOff';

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
	{ path = '', body }: { path?: string; body?: unknown } = {},
): Promise<T> => {
	const response = await fetch(`${API_PREFIX}/push${path}`, {
		method,
		...(body === undefined
			? {}
			: { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
	});

	if (!response.ok) {
		throw new RefusedByCrew((await toFailure(response)).message);
	}

	return schema.parse(await response.json());
};

export const readPush = (): Promise<ApiPush> => ask(pushSchema, 'GET');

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

const subscribe = async ({ publicKey, mine }: ApiPush): Promise<PushSubscription> => {
	const pushManager = await register();
	const kept = await pushManager.getSubscription();
	const key = keyOf(kept?.options.applicationServerKey);

	// One crew does not know may be one its push service gave up, which the browser never hears.
	if (kept && mine && (key === null || key === publicKey)) {
		return kept;
	}

	// Made for other keys of crew's, nothing sent now would reach it, and a new one is refused beside it.
	await kept?.unsubscribe();

	return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
};

const tellCrew = (subscription: PushSubscription): Promise<ApiPush> => {
	const { endpoint, keys } = subscription.toJSON();

	return ask(pushSchema, 'POST', {
		body: { endpoint, p256dh: keys?.p256dh, auth: keys?.auth },
	});
};

// Turned off here, so a half that is left over is taken away and not mended.
const isTurnedOff = (): boolean => {
	try {
		return localStorage.getItem(TURNED_OFF) === '1';
	} catch {
		return false;
	}
};

const setTurnedOff = (isOff: boolean): void => {
	try {
		if (isOff) {
			localStorage.setItem(TURNED_OFF, '1');
		} else {
			localStorage.removeItem(TURNED_OFF);
		}
	} catch {
		// Blocked storage: only a half left over by a failure could bring them back.
	}
};

let last: Promise<unknown> = Promise.resolve();

// One change of the two halves at a time: a mend under way would undo a press.
const inTurn = <T>(act: () => Promise<T>): Promise<T> => {
	const turn = last.then(act, act);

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

	return inTurn(async () => {
		const push = await tellCrew(await subscribe(await readPush()));

		setTurnedOff(false);
		clientLog('info', 'push', 'turned on');

		return push;
	});
};

const takeAway = async (): Promise<ApiPush> => {
	const push = await ask(pushSchema, 'DELETE');

	await (await findSubscription())?.unsubscribe();

	return push;
};

export const turnOff = (): Promise<ApiPush> =>
	inTurn(async () => {
		setTurnedOff(true);
		const push = await takeAway();

		clientLog('info', 'push', 'turned off');

		return push;
	});

export const saveWantsFinished = (wantsFinished: boolean): Promise<ApiPush> =>
	ask(pushSchema, 'POST', { path: '/settings', body: { wantsFinished } });

export const sendTest = async (): Promise<void> => {
	await ask(acceptedSchema, 'POST', { path: '/test' });
};

const mend = async (): Promise<ApiPush> => {
	const push = await readPush();
	const { hasPush, permission } = readFacts();

	if (!hasPush || permission !== 'granted') {
		return push;
	}

	const isLeft = push.mine !== null || (await findSubscription()) !== null;

	if (!isLeft) {
		return push;
	}

	return isTurnedOff() ? takeAway() : tellCrew(await subscribe(push));
};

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
