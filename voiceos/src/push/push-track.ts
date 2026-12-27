// Which needs a phone still has to hear of, and when, pure. A need waits a moment first, so one
// answered at once never rings, and longer while crew is on a screen somewhere.
import type { NeedKind, PushNeed } from './push-needs.js';

export const SETTLE_MS = 5_000;
// Time to read a plan at the computer before the phone rings too.
export const LOOKING_MS = 60_000;
// Told ids kept: far past what is ever open at once.
const TOLD_KEPT = 500;

export type AlertKind = NeedKind | 'finished';

export interface Alert extends Omit<PushNeed, 'kind'> {
	kind: AlertKind;
}

export interface Waiting {
	alert: Alert;
	// When crew first listed it, never the need's own time: another machine's clock, or an ask that was
	// open before the link came up, would make it due at once.
	since: number;
	// The phones still to hear of it; null until it is due.
	phones: string[] | null;
}

export interface Tracked {
	waiting: Map<string, Waiting>;
	told: Set<string>;
}

interface TrackParams {
	tracked: Tracked;
	// Everything open, most pressing first.
	alerts: Alert[];
	canNeedAgain: (id: string) => boolean;
	now: number;
}

export const keepNewest = (ids: Iterable<string>): Set<string> =>
	new Set([...ids].slice(-TOLD_KEPT));

// One need of a session waits at a time, its most pressing. One that leaves the list stops waiting and
// starts over if it comes back; one a phone already had counts as told.
export const track = ({ tracked, alerts, canNeedAgain, now }: TrackParams): Tracked => {
	const told = new Set([...tracked.told].filter((id) => !canNeedAgain(id)));
	const first = new Map<string, Alert>();

	for (const alert of alerts) {
		if (!first.has(alert.ref)) {
			first.set(alert.ref, alert);
		}
	}

	const waiting = new Map<string, Waiting>();

	for (const alert of first.values()) {
		if (!told.has(alert.id)) {
			waiting.set(alert.id, tracked.waiting.get(alert.id) ?? { alert, since: now, phones: null });
		}
	}

	for (const [id, { phones }] of tracked.waiting) {
		if (phones && !waiting.has(id) && !canNeedAgain(id)) {
			told.add(id);
		}
	}

	return { waiting, told: keepNewest(told) };
};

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
