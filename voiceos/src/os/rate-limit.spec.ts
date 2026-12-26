import { describe, expect, it } from 'bun:test';
import { type Bucket, RateLimiter, takeToken } from './rate-limit.js';
import { fakeClock } from './test-support.js';

const RULE = { capacity: 2, refillMs: 1000 };

describe('takeToken', () => {
	it.each<[string, Bucket | undefined, number, boolean, number]>([
		['no bucket yet → allowed, starts full minus one', undefined, 0, true, 1],
		['one token left → allowed, none left', { tokens: 1, atMs: 0 }, 0, true, 0],
		['empty, no time passed → refused', { tokens: 0, atMs: 0 }, 0, false, 0],
		[
			'empty, half a refill passed → refused, half a token kept',
			{ tokens: 0, atMs: 0 },
			500,
			false,
			0.5,
		],
		['empty, one refill passed → allowed', { tokens: 0, atMs: 0 }, 1000, true, 0],
		['long idle → refills only up to capacity', { tokens: 0, atMs: 0 }, 60_000, true, 1],
		[
			'clock went backwards → no refill, no negative time',
			{ tokens: 0, atMs: 5000 },
			1000,
			false,
			0,
		],
	])('%s', (_name, bucket, nowMs, allowed, tokensAfter) => {
		const out = takeToken(bucket, RULE, nowMs);

		expect(out.allowed).toBe(allowed);
		expect(out.bucket.tokens).toBeCloseTo(tokensAfter);
		expect(out.bucket.atMs).toBe(nowMs);
	});
});

describe('RateLimiter', () => {
	it('a key past its burst → refused until a token refills; other keys are unaffected', () => {
		const clock = fakeClock();
		const limits = new RateLimiter({ rules: { turn: RULE }, now: clock.now });

		const burst = [limits.allow('turn', 'a'), limits.allow('turn', 'a'), limits.allow('turn', 'a')];
		const other = limits.allow('turn', 'b');
		clock.advance(1000);
		const refilled = limits.allow('turn', 'a');

		expect(burst).toEqual([true, true, false]);
		expect(other).toBe(true);
		expect(refilled).toBe(true);
	});

	it('more keys than it keeps → the oldest is forgotten and starts full again', () => {
		const limits = new RateLimiter({
			rules: { turn: { capacity: 1, refillMs: 60_000 } },
			maxKeys: 2,
		});

		limits.allow('turn', 'a');
		limits.allow('turn', 'b');
		limits.allow('turn', 'c');

		expect(limits.allow('turn', 'a')).toBe(true);
		expect(limits.allow('turn', 'c')).toBe(false);
	});
});
