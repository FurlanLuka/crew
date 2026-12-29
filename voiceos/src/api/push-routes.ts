// /api/v1/push: a phone's notifications, turned on, changed, tested and off by that phone alone. The
// main token reads which phones have them, and nothing more.
import { type BucketRule, RateLimiter } from '../os/rate-limit.js';
import type { Push } from '../push/push-service.js';
import type { ApiCaller } from './http.js';
import { ApiFailure, readBody, type Route } from './request.js';
import { type ApiPush, pushSettingsBodySchema, pushSubscribeBodySchema } from './schema.js';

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

interface CreatePushRoutesParams {
	// Without it the routes answer 503.
	push: PushRoutes | undefined;
	readOrigins: () => string[];
}

export const createPushRoutes = ({ push, readOrigins }: CreatePushRoutesParams): Route[] => {
	const pushLimiter = new RateLimiter({ rules: PUSH_LIMITS });

	const requirePush = (): PushRoutes => {
		if (!push) {
			throw new ApiFailure('UNAVAILABLE', 'notifications are not available here');
		}

		return push;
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
		const { publicKey, read, listPhones } = requirePush();

		return Response.json(
			{
				publicKey,
				mine: phoneId ? read(phoneId) : null,
				phones: phoneId ? [] : listPhones(),
			} satisfies ApiPush,
			{ headers: { 'cache-control': 'no-store' } },
		);
	};

	return [
		{ method: 'GET', pattern: ['push'], run: ({ caller }) => readPush(caller) },
		{
			method: 'POST',
			pattern: ['push'],
			run: async ({ request, caller }) => {
				const phoneId = requirePhone(caller);
				const { subscribe } = requirePush();
				// A tap opens crew at this address, so it is checked for a bearer caller too.
				const origin = request.headers.get('origin') ?? '';

				if (!readOrigins().includes(origin) || !isSecureOrigin(origin)) {
					throw new ApiFailure(
						'ORIGIN_NOT_ALLOWED',
						'Notifications need a secure address of crew.',
					);
				}

				const body = await readBody(request, pushSubscribeBodySchema);
				const refusal = subscribe(phoneId, { ...body, origin });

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
				const { sendTest } = requirePush();

				if (!pushLimiter.allow('test', phoneId)) {
					throw new ApiFailure('RATE_LIMITED', 'Too many tests; try again in a moment.');
				}

				const outcome = await sendTest(phoneId);

				if (outcome === null) {
					throw notSubscribed();
				}

				if (outcome !== 'sent') {
					throw new ApiFailure(
						'UNAVAILABLE',
						outcome === 'retry'
							? "crew couldn't get the test to this phone's push service. It may be busy, or the computer offline. Try again in a few minutes."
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
	];
};
