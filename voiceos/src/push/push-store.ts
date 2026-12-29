// push.json: this crew's signing keys, each phone's subscription and what was already told. It sits
// beside the API keys (0600), not in crew's own folder, which a backup copies.
import { chmodSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { createLogger } from '../log.js';
import { writeJsonAtomic } from '../memory/json-file.js';
import { createVapidKeys, isVapidPair } from './web-push.js';

const log = createLogger('push');

const subscriptionSchema = z.object({
	phoneId: z.string(),
	endpoint: z.string(),
	p256dh: z.string(),
	auth: z.string(),
	// Where that phone opens crew: a tap goes back there.
	origin: z.string(),
	wantsFinished: z.boolean(),
});

export type Subscription = z.infer<typeof subscriptionSchema>;

const fileSchema = z.object({
	vapid: z.object({ publicKey: z.string(), privateKey: z.string() }).refine(isVapidPair),
	subscriptions: z.array(subscriptionSchema),
	told: z.array(z.string()).catch([]),
	// By need still open: who heard of it, and who joined later, while another phone has yet to.
	heard: z
		.record(z.string(), z.object({ reached: z.array(z.string()), joined: z.array(z.string()) }))
		.catch({}),
});

type PushFile = z.infer<typeof fileSchema>;

const isMissing = (error: unknown): boolean =>
	error instanceof Error && 'code' in error && error.code === 'ENOENT';

const load = (file: string): PushFile | null => {
	try {
		const read = fileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

		chmodSync(file, 0o600);

		return read;
	} catch (error) {
		if (!isMissing(error)) {
			// The phones subscribe again by themselves when crew is next opened on them. Its name alone: a
			// parse error quotes the file, keys and all.
			log.warn('push file unreadable: starting over', {
				reason: error instanceof Error ? error.name : 'unknown',
			});
		}

		return null;
	}
};

export interface PushStore {
	readonly vapid: PushFile['vapid'];
	readonly told: string[];
	readonly heard: PushFile['heard'];
	list: () => Subscription[];
	find: (phoneId: string) => Subscription | undefined;
	put: (subscription: Subscription) => void;
	remove: (phoneId: string) => void;
	setTold: (told: string[], heard: PushFile['heard']) => void;
}

// Written only once a phone subscribed: a crew nobody turned this on for has no such file.
export const createPushStore = (file: string): PushStore => {
	const kept: PushFile = load(file) ?? {
		vapid: createVapidKeys(),
		subscriptions: [],
		told: [],
		heard: {},
	};

	const save = (): void => writeJsonAtomic(file, kept, { mode: 0o600 });

	return {
		vapid: kept.vapid,
		get told() {
			return kept.told;
		},
		get heard() {
			return kept.heard;
		},
		list: () => [...kept.subscriptions],
		find: (phoneId) => kept.subscriptions.find((each) => each.phoneId === phoneId),
		// One a phone; a browser paired again under a new code takes its subscription along.
		put: (subscription) => {
			kept.subscriptions = [
				...kept.subscriptions.filter(
					({ phoneId, endpoint }) =>
						phoneId !== subscription.phoneId && endpoint !== subscription.endpoint,
				),
				subscription,
			];
			save();
		},
		remove: (phoneId) => {
			const left = kept.subscriptions.filter((each) => each.phoneId !== phoneId);

			if (left.length !== kept.subscriptions.length) {
				kept.subscriptions = left;
				save();
			}
		},
		setTold: (told, heard) => {
			kept.told = told;
			kept.heard = heard;

			if (kept.subscriptions.length > 0) {
				save();
			}
		},
	};
};
