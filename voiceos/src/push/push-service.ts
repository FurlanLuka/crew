// A phone's notifications: what needs the developer is looked for after every change of the state, and
// what still waits a moment later goes to each phone that asked for it. It only reads the state.
import { createLogger } from '../log.js';
import { type CancelTimer, type Clock, SYSTEM_CLOCK } from '../os/clock.js';
import { readTurnNews } from '../os/announce-feed.js';
import type { Stamped, State } from '../shared/protocol.js';
import { type PushText, TEST_TEXT, toPayload, toPushText, toTopic } from './push-message.js';
import { canNeedAgain, listPushNeeds } from './push-needs.js';
import { createPushStore, type Subscription } from './push-store.js';
import {
	type Alert,
	isDue,
	keepNewest,
	planForPhone,
	track,
	type Tracked,
	type Waiting,
} from './push-track.js';
import {
	createPushSender,
	type Fetch,
	isPushAuth,
	isPushEndpoint,
	isPushKey,
	type PushOutcome,
	type PushTarget,
} from './web-push.js';

const log = createLogger('push');

// A streaming reply changes the state many times a second; a look a second is soon enough.
export const CHECK_MS = 1_000;
export const RETRY_MS = [5_000, 30_000, 120_000];
const NEED_TTL_S = 24 * 60 * 60;
const FINISHED_TTL_S = 4 * 60 * 60;

export interface PushState {
	wantsFinished: boolean;
	// The last one never got through, retries and all.
	hasFailed: boolean;
}

export type SubscribeRefusal = 'BAD_ENDPOINT' | 'BAD_KEYS';

export interface Push {
	readonly publicKey: string;
	listPhones: () => string[];
	read: (phoneId: string) => PushState | null;
	subscribe: (
		phoneId: string,
		subscription: PushTarget & { origin: string },
	) => SubscribeRefusal | null;
	// False: that phone has no subscription.
	setWantsFinished: (phoneId: string, wantsFinished: boolean) => boolean;
	unsubscribe: (phoneId: string) => void;
	sendTest: (phoneId: string) => Promise<PushOutcome | null>;
	// Forgets the phones removed from crew.
	endRevoked: () => void;
	stop: () => void;
}

interface CreatePushParams {
	file: string;
	subscribe: (listener: (stamped: Stamped, state: State) => void) => () => void;
	readState: () => State;
	// When crew was last said to be on that phone's screen, on any screen with none named; null: it is not.
	lastLook: (phoneId?: string) => number | null;
	// False also while phones.json cannot be read: nothing is sent then.
	hasPhone: (phoneId: string) => boolean;
	// True only once phones.json says so.
	isRevoked: (phoneId: string) => boolean;
	fetch?: Fetch;
	clock?: Clock;
}

interface Trouble {
	attempts: number;
	retryAt: number;
}

export const createPush = ({
	file,
	subscribe,
	readState,
	lastLook,
	hasPhone,
	isRevoked,
	fetch,
	clock = SYSTEM_CLOCK,
}: CreatePushParams): Push => {
	const store = createPushStore(file);
	const send = createPushSender({
		vapid: store.vapid,
		now: clock.now,
		...(fetch ? { fetch } : {}),
	});

	let tracked: Tracked = { waiting: new Map(), told: new Set(store.told) };
	// Turns that finished with nothing to answer, until they are told.
	let finished: Alert[] = [];
	let before = readState();
	let cancelCheck: CancelTimer | null = null;
	let isStopped = false;
	const sending = new Set<string>();
	const troubles = new Map<string, Trouble>();
	const failed = new Set<string>();
	// When a phone turned them on: what already waited then was on its screen.
	const joinedAt = new Map<string, number>();

	const checkSoon = (): void => {
		if (!cancelCheck && !isStopped) {
			cancelCheck = clock.after(CHECK_MS, () => {
				cancelCheck = null;
				check();
			});
		}
	};

	const tell = (id: string): void => {
		tracked.waiting.delete(id);
		tracked.told = keepNewest([...tracked.told, id]);
		finished = finished.filter((each) => each.id !== id);
	};

	// That phone is done with these; one no phone waits for is told.
	const settle = (phoneId: string, ids: string[]): void => {
		for (const id of ids) {
			const waiting = tracked.waiting.get(id);

			if (waiting) {
				waiting.phones = (waiting.phones ?? []).filter((each) => each !== phoneId);
			}

			if (!waiting?.phones?.length) {
				tell(id);
			}
		}
	};

	const saveTold = (): void => {
		const told = [...tracked.told];

		if (told.join('\n') !== store.told.join('\n')) {
			try {
				store.setTold(told);
			} catch (error) {
				log.error('push file not written', { error: String(error) });
			}
		}
	};

	const post = (
		{ endpoint, p256dh, auth, origin }: Subscription,
		{ text, isFinished }: { text: PushText; isFinished: boolean },
	): Promise<PushOutcome> =>
		send({
			target: { endpoint, p256dh, auth },
			body: toPayload(text, origin),
			topic: toTopic(text.tag, store.vapid.privateKey),
			urgency: isFinished ? 'normal' : 'high',
			ttlSeconds: isFinished ? FINISHED_TTL_S : NEED_TTL_S,
		});

	// The phone may have subscribed again meanwhile: only the subscription that is gone goes.
	const dropGone = ({ phoneId, endpoint }: Subscription): void => {
		if (store.find(phoneId)?.endpoint === endpoint) {
			store.remove(phoneId);
		}
	};

	const deliver = async (subscription: Subscription, alerts: Alert[]): Promise<void> => {
		const { phoneId } = subscription;
		const text = toPushText(readState(), alerts);

		if (!text) {
			return;
		}

		const ids = alerts.map(({ id }) => id);

		sending.add(phoneId);
		const outcome = await post(subscription, {
			text,
			isFinished: alerts.every(({ kind }) => kind === 'finished'),
		});
		sending.delete(phoneId);
		log.info('notification', { phone: phoneId, kinds: alerts.map(({ kind }) => kind), outcome });

		const attempts = (troubles.get(phoneId)?.attempts ?? 0) + 1;
		const wait = RETRY_MS[attempts - 1];

		if (outcome === 'retry' && wait !== undefined) {
			troubles.set(phoneId, { attempts, retryAt: clock.now() + wait });
			checkSoon();

			return;
		}

		troubles.delete(phoneId);

		if (outcome === 'sent') {
			failed.delete(phoneId);
		} else {
			failed.add(phoneId);
		}

		if (outcome === 'gone') {
			dropGone(subscription);
		}

		settle(phoneId, ids);
		saveTold();
		checkSoon();
	};

	const phonesFor = ({ alert, since }: Waiting, isLookedAt: boolean): string[] => {
		const isFinished = alert.kind === 'finished';

		// The page on screen shows a finished turn itself.
		return isFinished && isLookedAt
			? []
			: store
					.list()
					.filter(({ wantsFinished }) => !isFinished || wantsFinished)
					.filter(({ phoneId }) => (joinedAt.get(phoneId) ?? -Infinity) < since)
					.map(({ phoneId }) => phoneId);
	};

	const sendTo = (subscription: Subscription): void => {
		const { phoneId } = subscription;

		if (
			sending.has(phoneId) ||
			clock.now() < (troubles.get(phoneId)?.retryAt ?? 0) ||
			!hasPhone(phoneId)
		) {
			return;
		}

		const look = lastLook(phoneId);
		const due = [...tracked.waiting.values()].filter(({ phones }) => phones?.includes(phoneId));
		const planned = due.map(({ alert, since }) => ({
			alert,
			plan: planForPhone({ since, lastLook: look }),
		}));
		const alertsAs = (plan: 'send' | 'seen') =>
			planned.filter((each) => each.plan === plan).map(({ alert }) => alert);

		settle(
			phoneId,
			alertsAs('seen').map(({ id }) => id),
		);

		const alerts = alertsAs('send');

		if (alerts.length > 0) {
			void deliver(subscription, alerts);
		}
	};

	const check = (): void => {
		const state = readState();
		const now = clock.now();
		const needs = listPushNeeds(state);
		const needing = new Set(needs.map(({ ref }) => ref));

		// At work again, or asking after all: it has not finished.
		finished = finished.filter(
			({ ref }) => state.sessions[ref]?.status === 'idle' && !needing.has(ref),
		);
		tracked = track({
			tracked,
			alerts: [...needs, ...finished],
			canNeedAgain: (id) => canNeedAgain(state, id),
			now,
		});

		const isLookedAt = lastLook() !== null;
		const subscribed = new Set(store.list().map(({ phoneId }) => phoneId));

		for (const waiting of [...tracked.waiting.values()]) {
			const isShort = waiting.alert.kind === 'finished';

			if (
				!waiting.phones &&
				isDue({ since: waiting.since, now, isLookedAt: isLookedAt && !isShort })
			) {
				waiting.phones = phonesFor(waiting, isLookedAt);
			}

			if (waiting.phones) {
				waiting.phones = waiting.phones.filter((phoneId) => subscribed.has(phoneId));

				if (waiting.phones.length === 0) {
					tell(waiting.alert.id);
				}
			}
		}

		for (const subscription of store.list()) {
			sendTo(subscription);
		}

		saveTold();

		if (tracked.waiting.size > 0) {
			checkSoon();
		}
	};

	const unsubscribeStore = subscribe((stamped, state) => {
		const news = readTurnNews({ stamped, before, state, boot: 'push' });

		before = state;

		if (news && store.list().some(({ wantsFinished }) => wantsFinished)) {
			finished = [
				...finished.filter(({ ref }) => ref !== news.ref),
				{ id: `finished:${news.id}:${stamped.at}`, ref: news.ref, kind: 'finished' },
			];
		}

		checkSoon();
	});

	checkSoon();

	return {
		publicKey: store.vapid.publicKey,
		listPhones: () => store.list().map(({ phoneId }) => phoneId),
		read: (phoneId) => {
			const kept = store.find(phoneId);

			return kept ? { wantsFinished: kept.wantsFinished, hasFailed: failed.has(phoneId) } : null;
		},
		subscribe: (phoneId, { endpoint, p256dh, auth, origin }) => {
			if (!isPushEndpoint(endpoint)) {
				return 'BAD_ENDPOINT';
			}

			if (!isPushKey(p256dh) || !isPushAuth(auth)) {
				return 'BAD_KEYS';
			}

			const kept = store.find(phoneId);

			if (!kept) {
				// So that what came up within the last second is known to have been there first.
				check();
				joinedAt.set(phoneId, clock.now());
			}

			store.put({
				phoneId,
				endpoint,
				p256dh,
				auth,
				origin,
				wantsFinished: kept?.wantsFinished ?? false,
			});

			if (kept?.endpoint !== endpoint) {
				troubles.delete(phoneId);
				failed.delete(phoneId);
				log.info('phone subscribed', { phone: phoneId });
			}

			return null;
		},
		setWantsFinished: (phoneId, wantsFinished) => {
			const kept = store.find(phoneId);

			if (kept) {
				store.put({ ...kept, wantsFinished });
			}

			return kept !== undefined;
		},
		unsubscribe: (phoneId) => {
			store.remove(phoneId);
			failed.delete(phoneId);
			troubles.delete(phoneId);
			log.info('phone unsubscribed', { phone: phoneId });
		},
		sendTest: async (phoneId) => {
			const subscription = store.find(phoneId);

			if (!subscription) {
				return null;
			}

			const outcome = await post(subscription, { text: TEST_TEXT, isFinished: false });

			log.info('test notification', { phone: phoneId, outcome });

			if (outcome === 'sent') {
				failed.delete(phoneId);
			} else if (outcome === 'gone') {
				dropGone(subscription);
			}

			return outcome;
		},
		endRevoked: () => {
			for (const { phoneId } of store.list()) {
				if (isRevoked(phoneId)) {
					store.remove(phoneId);
					failed.delete(phoneId);
					troubles.delete(phoneId);
					log.info('removed phone forgotten', { phone: phoneId });
				}
			}
		},
		stop: () => {
			isStopped = true;
			unsubscribeStore();
			cancelCheck?.();
		},
	};
};
