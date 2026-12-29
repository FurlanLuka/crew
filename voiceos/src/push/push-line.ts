// How sending to one phone goes, pure: when to try again after a failure, and when the phone is told.
import type { PushOutcome } from './web-push.js';

// The last one again and again, for as long as something waits: a computer may be offline for hours.
const RETRY_MS = [5_000, 30_000, 120_000];
// Said on the phone only once it is more than a hiccup.
const FAILED_AFTER = RETRY_MS.length;

export interface LineHealth {
	attempts: number;
	failedAt: number;
	hasFailed: boolean;
}

export const FRESH_LINE: LineHealth = { attempts: 0, failedAt: 0, hasFailed: false };

export const foldOutcome = (
	{ attempts }: LineHealth,
	outcome: Exclude<PushOutcome, 'gone'>,
	now: number,
): LineHealth =>
	outcome === 'retry'
		? { attempts: attempts + 1, failedAt: now, hasFailed: attempts + 1 >= FAILED_AFTER }
		: { ...FRESH_LINE, hasFailed: outcome === 'refused' };

export const isResting = ({ attempts, failedAt }: LineHealth, now: number): boolean => {
	const wait = RETRY_MS[Math.min(attempts, RETRY_MS.length) - 1] ?? 0;
	const passed = now - failedAt;

	// Below 0 the clock was set back.
	return passed >= 0 && passed < wait;
};
