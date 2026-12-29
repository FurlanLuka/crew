// A phone's notifications: what needs the developer is looked for after every change of the state, and
// what still waits a moment later goes to each phone that asked for it. It only reads the state.
import { createLogger } from '../log.js';
import { readTurnNews } from '../os/announce-feed.js';
import { type CancelTimer, type Clock, SYSTEM_CLOCK } from '../os/clock.js';
import type { Stamped, State } from '../shared/protocol.js';
import { foldOutcome, FRESH_LINE, isResting, type LineHealth } from './push-line.js';
import { type PushText, TEST_TEXT, toPayload, toPushText, toTopic } from './push-message.js';
import { canNeedAgain, listPushNeeds } from './push-needs.js';
import { createPushStore, type Subscription } from './push-store.js';
import {
	type Alert,
	listForPhone,
	listOfSameSessions,
	listHeard,
	settle,
	track,
	type Tracked,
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
const CHECK_MS = 1_000;
const NEED_TTL_S = 24 * 60 * 60;
const FINISHED_TTL_S = 4 * 60 * 60;

export interface PushState {
	wantsFinished: boolean;
	// The last one did not get through: refused, or tried again more than once.
	hasFailed: boolean;
}

export type SubscribeRefusal = 'BAD_ENDPOINT' | 'BAD_KEYS';

export interface Push {
	readonly publicKey: string;
	listPhones: () => string[];
	read: (phoneId: string) => PushState | null;
	subscribe: (
		phoneId: string,
		// wantsFinished: that phone's own word for it, when it has one.
		subscription: PushTarget & { origin: string; wantsFinished?: boolean | undefined },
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

// Forgotten with its subscription, so what an old one answers changes nothing.
interface PhoneLine {
	isSending: boolean;
	health: LineHealth;
}

// A machine that was out of reach reports the turns that ended meanwhile all in one input.
const readFinished = (stamped: Stamped, before: State, state: State): Alert[] => {
	const { input } = stamped;
	const inputs = input.type === 'machine_resynced' ? input.inputs : [input];

	return inputs.flatMap((each): Alert[] => {
		const news = readTurnNews({
			stamped: { ...stamped, input: each },
			before,
			state,
			boot: String(stamped.at),
		});

		return news
			? [{ id: `finished:${news.id}`, ref: news.ref, kind: 'finished', reply: news.text }]
			: [];
	});
};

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

	let tracked: Tracked = {
		waiting: new Map(),
		told: new Set(store.told),
		earlier: new Map(
			Object.entries(store.heard).map(([id, { reached, joined }]) => [
				id,
				{ reached: new Set(reached), joined: new Set(joined) },
			]),
		),
	};
	// The last turn of each session that ended with nothing to answer.
	let finishedTurns: Alert[] = [];
	let before = readState();
	let cancelCheck: CancelTimer | null = null;
	let isStopped = false;
	const lines = new Map<string, PhoneLine>();

	const lineOf = (phoneId: string): PhoneLine => {
		const line = lines.get(phoneId) ?? { isSending: false, health: FRESH_LINE };

		lines.set(phoneId, line);

		return line;
	};

	const checkSoon = (): void => {
		if (!cancelCheck && !isStopped) {
			cancelCheck = clock.after(CHECK_MS, () => {
				cancelCheck = null;
				check();
			});
		}
	};

	// With nobody asking, a full disk must not take the server down; the memory stays right.
	const keep = (write: () => void): void => {
		try {
			write();
		} catch (error) {
			log.error('push file not written', { error: String(error) });
		}
	};

	const forget = (phoneId: string): void => {
		lines.delete(phoneId);
		keep(() => store.remove(phoneId));
	};

	const settleAll = (): void => {
		tracked = settle(tracked, store.list());
		const told = [...tracked.told];

		const heard = listHeard(tracked);

		if (JSON.stringify([told, heard]) !== JSON.stringify([store.told, store.heard])) {
			keep(() => store.setTold(told, heard));
		}
	};

	const post = (
		{ endpoint, p256dh, auth, origin }: Subscription,
		text: PushText,
	): Promise<PushOutcome> =>
		send({
			target: { endpoint, p256dh, auth },
			body: toPayload(text, origin),
			topic: toTopic(text.tag, store.vapid.privateKey),
			urgency: text.isNeed ? 'high' : 'normal',
			ttlSeconds: text.isNeed ? NEED_TTL_S : FINISHED_TTL_S,
		});

	const deliver = async (subscription: Subscription, alerts: Alert[]): Promise<void> => {
		const { phoneId } = subscription;
		const line = lineOf(phoneId);
		const covered = listOfSameSessions(tracked.waiting, alerts);
		const text = toPushText(readState(), alerts, listPushNeeds(readState()));

		if (!text) {
			return;
		}

		line.isSending = true;
		const outcome = await post(subscription, text);

		line.isSending = false;
		log.info('notification', { phone: phoneId, kinds: alerts.map(({ kind }) => kind), outcome });

		// Turned off, or subscribed anew meanwhile.
		if (lines.get(phoneId) !== line) {
			return;
		}

		if (outcome === 'gone') {
			forget(phoneId);
		} else {
			line.health = foldOutcome(line.health, outcome, clock.now());
		}

		for (const { alert, reached } of outcome === 'sent' || outcome === 'refused' ? covered : []) {
			reached.add(phoneId);

			// Out of sight since it was sent, on a machine out of reach: it did ring.
			if (!tracked.waiting.has(alert.id) && !canNeedAgain(readState(), alert.id)) {
				tracked.told.add(alert.id);
			}
		}

		settleAll();
		checkSoon();
	};

	const sendTo = (subscription: Subscription): void => {
		const { phoneId } = subscription;
		const line = lineOf(phoneId);

		if (line.isSending || !hasPhone(phoneId)) {
			return;
		}

		const {
			send: alerts,
			seen,
			isOpen,
		} = listForPhone({
			waiting: tracked.waiting,
			phone: subscription,
			now: clock.now(),
			isLookedAt: lastLook() !== null,
			lastLook: lastLook(phoneId),
		});

		for (const { id } of seen) {
			tracked.waiting.get(id)?.reached.add(phoneId);
		}

		if (!isOpen) {
			// Answered while it was tried again: the next one goes at once.
			line.health = { ...line.health, attempts: 0 };
		} else if (alerts.length > 0 && !isResting(line.health, clock.now())) {
			deliver(subscription, alerts).catch((error: unknown) => {
				line.isSending = false;
				line.health = foldOutcome(line.health, 'retry', clock.now());
				log.error('notification not sent', { error: String(error) });
			});
		}
	};

	const check = (): void => {
		const state = readState();

		// At work again: it has not finished.
		finishedTurns = finishedTurns.filter(
			({ id, ref }) => state.sessions[ref]?.status === 'idle' && !tracked.told.has(id),
		);
		tracked = track({
			tracked,
			alerts: [...listPushNeeds(state), ...finishedTurns],
			canNeedAgain: (id) => canNeedAgain(state, id),
			now: clock.now(),
		});

		for (const subscription of store.list()) {
			sendTo(subscription);
		}

		settleAll();

		if (tracked.waiting.size > 0) {
			checkSoon();
		}
	};

	const unsubscribeStore = subscribe((stamped, state) => {
		const ended = store.list().some(({ wantsFinished }) => wantsFinished)
			? readFinished(stamped, before, state)
			: [];
		const refs = new Set(ended.map(({ ref }) => ref));

		before = state;
		finishedTurns = [...finishedTurns.filter(({ ref }) => !refs.has(ref)), ...ended];
		checkSoon();
	});

	checkSoon();

	return {
		publicKey: store.vapid.publicKey,
		listPhones: () => store.list().map(({ phoneId }) => phoneId),
		read: (phoneId) => {
			const kept = store.find(phoneId);

			return kept
				? { wantsFinished: kept.wantsFinished, hasFailed: lineOf(phoneId).health.hasFailed }
				: null;
		},
		subscribe: (phoneId, { endpoint, p256dh, auth, origin, wantsFinished }) => {
			if (!isPushEndpoint(endpoint)) {
				// The only way to learn of one missing from the list.
				log.warn('push service not known', {
					host: URL.parse(endpoint)?.hostname.slice(0, 100) ?? null,
				});

				return 'BAD_ENDPOINT';
			}

			if (!isPushKey(p256dh) || !isPushAuth(auth)) {
				return 'BAD_KEYS';
			}

			const kept = store.find(phoneId);

			if (!kept) {
				// What waits now is on its screen: it rings for what comes next.
				check();

				for (const { joined } of tracked.waiting.values()) {
					joined.add(phoneId);
				}
			}

			store.put({
				phoneId,
				endpoint,
				p256dh,
				auth,
				origin,
				wantsFinished: wantsFinished ?? kept?.wantsFinished ?? false,
			});

			if (kept?.endpoint !== endpoint) {
				lines.delete(phoneId);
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
			lines.delete(phoneId);
			store.remove(phoneId);
			log.info('phone unsubscribed', { phone: phoneId });
		},
		sendTest: async (phoneId) => {
			const subscription = store.find(phoneId);

			if (!subscription) {
				return null;
			}

			const outcome = await post(subscription, TEST_TEXT);

			log.info('test notification', { phone: phoneId, outcome });

			// The phone may have subscribed again meanwhile.
			if (store.find(phoneId)?.endpoint !== subscription.endpoint) {
				return outcome;
			}

			if (outcome === 'sent') {
				const line = lineOf(phoneId);

				line.health = foldOutcome(line.health, outcome, clock.now());
			} else if (outcome === 'gone') {
				forget(phoneId);
			}

			return outcome;
		},
		endRevoked: () => {
			for (const { phoneId } of store.list()) {
				if (isRevoked(phoneId)) {
					forget(phoneId);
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
