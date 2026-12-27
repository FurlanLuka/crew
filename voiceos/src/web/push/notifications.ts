// This phone's notifications: the browser's own subscription, and crew's copy of it. The two are
// brought together each time the app opens, since either may have lost its half.
import type { z } from 'zod';
import {
	API_PREFIX,
	acceptedSchema,
	apiErrorSchema,
	type ApiPush,
	pushSchema,
} from '../../api/schema.js';
import { clientLog } from '../client-log.js';
import { isStandalone } from '../os/use-install.js';
import { readPlatform } from '../phone.js';
import { type BrowserFacts, keyOf } from './notification-state.js';

const WORKER = '/push-worker.js';

export const readFacts = (): BrowserFacts => ({
	platform: readPlatform(navigator.userAgent, navigator.maxTouchPoints),
	isStandalone: isStandalone(),
	isSecure: window.isSecureContext,
	hasPush: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
	permission: 'Notification' in window ? Notification.permission : 'default',
});

// What crew refused, in words the page can show.
export class RefusedByCrew extends Error {}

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
	const reply: unknown = await response.json().catch(() => null);

	if (!response.ok) {
		const refusal = apiErrorSchema.safeParse(reply);

		throw new RefusedByCrew(
			refusal.success ? refusal.data.error.message : `crew answered ${response.status}`,
		);
	}

	return schema.parse(reply);
};

export const readPush = (): Promise<ApiPush> => ask(pushSchema, 'GET');

const findSubscription = async (): Promise<PushSubscription | null> => {
	const registration = await navigator.serviceWorker.getRegistration('/');

	return (await registration?.pushManager.getSubscription()) ?? null;
};

const subscribe = async (publicKey: string): Promise<PushSubscription> => {
	await navigator.serviceWorker.register(WORKER, { scope: '/' });
	const { pushManager } = await navigator.serviceWorker.ready;
	const kept = await pushManager.getSubscription();
	const key = keyOf(kept?.options.applicationServerKey);

	if (kept && (key === null || key === publicKey)) {
		return kept;
	}

	// Made for other keys of crew's: nothing sent now would reach it, and a new one is refused beside it.
	await kept?.unsubscribe();

	return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
};

const tellCrew = (subscription: PushSubscription): Promise<ApiPush> => {
	const { endpoint, keys } = subscription.toJSON();

	return ask(pushSchema, 'POST', {
		body: { endpoint, p256dh: keys?.p256dh, auth: keys?.auth },
	});
};

// Called straight from the tap: a browser asks only then, and an iPhone counts any wait before it as
// too late.
export const turnOn = async (): Promise<ApiPush | 'not_allowed'> => {
	const permission = await Notification.requestPermission();

	clientLog('info', 'push', 'permission asked', { permission });

	if (permission !== 'granted') {
		return 'not_allowed';
	}

	const { publicKey } = await readPush();
	const push = await tellCrew(await subscribe(publicKey));

	clientLog('info', 'push', 'turned on');

	return push;
};

export const turnOff = async (): Promise<ApiPush> => {
	const push = await ask(pushSchema, 'DELETE');

	await (await findSubscription())?.unsubscribe();
	clientLog('info', 'push', 'turned off');

	return push;
};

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

	if (!push.mine && !(await findSubscription())) {
		return push;
	}

	return tellCrew(await subscribe(push.publicKey));
};

let mending: Promise<ApiPush> | null = null;

// Only for a phone that had them on: it never asks for anything. One at a time, however many cards ask.
export const bringTogether = (): Promise<ApiPush> => {
	mending ??= mend().finally(() => {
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
