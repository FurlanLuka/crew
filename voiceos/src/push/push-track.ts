// Which needs a phone still has to hear of, and when; no clock and no state of its own. A need waits a
// moment first, so one answered at once never rings, and longer while crew is on a screen somewhere.
import type { NeedKind, PushNeed } from './push-needs.js';

export const SETTLE_MS = 5_000;
// Time to read a plan at the computer before the phone rings too.
export const LOOKING_MS = 60_000;
// Told ids kept beside those still open: a need may be out of sight a while, on a machine out of reach.
const TOLD_KEPT = 500;

export type AlertKind = NeedKind | 'finished';

const ASKS: ReadonlySet<AlertKind> = new Set(['permission', 'question', 'plan', 'reply']);

export interface Alert extends Omit<PushNeed, 'kind'> {
	kind: AlertKind;
	// finished: the reply itself. A machine that was out of reach reports it with the turn's end alone.
	reply?: string;
}

// The same object for as long as the need waits, a new one when it starts over: a send on its way marks
// the one it was for.
export interface Waiting {
	alert: Alert;
	// When crew first listed it, never the need's own time: another machine's clock, or an ask that was
	// open before the link came up, would make it due at once.
	since: number;
	// The phones done with it: it rang there, was on their screen, or their push service will not take it.
	reached: Set<string>;
	// The phones that turned notifications on once it was open: it is not for them.
	joined: Set<string>;
}

export type Heard = Pick<Waiting, 'reached' | 'joined'>;

// As push.json keeps it.
export type HeardPhones = Record<keyof Heard, string[]>;

export interface Tracked {
	// Most pressing first.
	waiting: Map<string, Waiting>;
	told: Set<string>;
	// As it stood before a restart, for the needs some phone has still to hear of, until they are listed again.
	earlier: Map<string, Heard>;
}

export interface PushPhone {
	phoneId: string;
	wantsFinished: boolean;
}

interface TrackParams {
	tracked: Tracked;
	// Everything open, most pressing first.
	alerts: Alert[];
	canNeedAgain: (id: string) => boolean;
	now: number;
}

// One that leaves the list and comes back starts over, unless a phone had it: that one is told.
export const track = ({ tracked, alerts, canNeedAgain, now }: TrackParams): Tracked => {
	const told = new Set([...tracked.told].filter((id) => !canNeedAgain(id)));
	const waiting = new Map<string, Waiting>();
	// Sessions whose question was told and is still open.
	const asked = new Set<string>();
	const earlier = new Map([...tracked.earlier].filter(([id]) => !canNeedAgain(id)));

	for (const alert of alerts) {
		// A task that asked is marked as waiting a while after: the same matter, not a second one.
		if (alert.kind === 'task' && asked.has(alert.ref)) {
			told.add(alert.id);
		}

		if (told.has(alert.id)) {
			if (ASKS.has(alert.kind)) {
				asked.add(alert.ref);
			}

			continue;
		}

		const kept = tracked.waiting.get(alert.id) ?? {
			alert,
			since: now,
			reached: new Set(earlier.get(alert.id)?.reached),
			joined: new Set(earlier.get(alert.id)?.joined),
		};

		earlier.delete(alert.id);

		// The computer's clock may be set back: it would wait until the old time came round again.
		kept.since = Math.min(kept.since, now);
		waiting.set(alert.id, kept);
	}

	for (const [id, { reached }] of tracked.waiting) {
		if (reached.size > 0 && !waiting.has(id) && !canNeedAgain(id)) {
			told.add(id);
		}
	}

	const open = new Set(alerts.map(({ id }) => id));
	const past = [...told].filter((id) => !open.has(id)).slice(-TOLD_KEPT);

	return {
		waiting,
		told: new Set([...past, ...[...told].filter((id) => open.has(id))]),
		earlier: new Map([...earlier].filter(([id]) => !told.has(id)).slice(-TOLD_KEPT)),
	};
};

const isFor = (
	{ alert, reached, joined }: Waiting,
	{ phoneId, wantsFinished }: PushPhone,
): boolean =>
	!reached.has(phoneId) && !joined.has(phoneId) && (alert.kind !== 'finished' || wantsFinished);

// Told once no phone is left to hear of it, so at once while none is subscribed.
export const settle = ({ waiting, told, earlier }: Tracked, phones: PushPhone[]): Tracked => {
	const isLeft = (each: Waiting) => phones.some((phone) => isFor(each, phone));

	return {
		waiting: new Map([...waiting].filter(([, each]) => isLeft(each))),
		told: new Set([...told, ...[...waiting].flatMap(([id, each]) => (isLeft(each) ? [] : [id]))]),
		earlier,
	};
};

// What a restart must not forget: who heard of a need that another phone still waits for. A finished turn
// is not among them, since no restart lists it again.
export const listHeard = ({ waiting, earlier }: Tracked): Record<string, HeardPhones> =>
	Object.fromEntries(
		[...earlier, ...[...waiting].filter(([, { alert }]) => alert.kind !== 'finished')]
			.filter(([, { reached, joined }]) => reached.size + joined.size > 0)
			.map(([id, { reached, joined }]) => [id, { reached: [...reached], joined: [...joined] }]),
	);

interface DueParams {
	since: number;
	now: number;
	// Crew is on some screen now, a computer's or another phone's.
	isLookedAt: boolean;
}

export const isDue = ({ since, now, isLookedAt }: DueParams): boolean =>
	now - since >= (isLookedAt ? LOOKING_MS : SETTLE_MS);

interface PhonePlanParams {
	since: number;
	// When this phone last said crew is on its screen; null when it is not.
	lastLook: number | null;
}

// seen: crew was still on that phone's screen once the need could be read there. wait: it says it is,
// but may have been locked since without a last word.
export const planForPhone = ({ since, lastLook }: PhonePlanParams): 'send' | 'wait' | 'seen' => {
	if (lastLook === null) {
		return 'send';
	}

	return lastLook >= since + SETTLE_MS ? 'seen' : 'wait';
};

interface ListForPhoneParams extends Omit<DueParams, 'since'>, Omit<PhonePlanParams, 'since'> {
	waiting: Map<string, Waiting>;
	phone: PushPhone;
}

interface ForPhone {
	send: Alert[];
	seen: Alert[];
	// Something is left to tell this phone, due or not yet.
	isOpen: boolean;
}

// What to do for this phone now, one need a session: its most pressing.
export const listForPhone = ({
	waiting,
	phone,
	now,
	isLookedAt,
	lastLook,
}: ListForPhoneParams): ForPhone => {
	const plans = [...waiting.values()]
		.filter((each) => isFor(each, phone))
		.map((each) => ({ ...each, plan: planForPhone({ since: each.since, lastLook }) }));
	const first = new Map<string, (typeof plans)[number]>();

	for (const each of plans) {
		if (each.plan !== 'seen' && !first.has(each.alert.ref)) {
			first.set(each.alert.ref, each);
		}
	}

	return {
		send: [...first.values()]
			.filter(({ plan, since }) => plan === 'send' && isDue({ since, now, isLookedAt }))
			.map(({ alert }) => alert),
		// At once, not when it is due: it was read there, and the phone may be locked before that.
		seen: plans.filter(({ plan }) => plan === 'seen').map(({ alert }) => alert),
		isOpen: first.size > 0,
	};
};

// Everything these sessions wait with now: one word of a session is enough for all of it.
export const listOfSameSessions = (waiting: Map<string, Waiting>, alerts: Alert[]): Waiting[] => {
	const refs = new Set(alerts.map(({ ref }) => ref));

	return [...waiting.values()].filter(({ alert }) => refs.has(alert.ref));
};
