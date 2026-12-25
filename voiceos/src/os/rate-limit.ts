import { evictOldest } from './bounded.js';

/** A token bucket: up to `capacity` at once, then one more every `refillMs`. */
export interface BucketRule {
	capacity: number;
	refillMs: number;
}

export interface Bucket {
	tokens: number;
	atMs: number;
}

/** Takes one token if there is one. A missing bucket starts full. */
export const takeToken = (
	bucket: Bucket | undefined,
	rule: BucketRule,
	nowMs: number,
): { bucket: Bucket; allowed: boolean } => {
	const since = bucket ? Math.max(0, nowMs - bucket.atMs) : 0;
	const tokens = bucket
		? Math.min(rule.capacity, bucket.tokens + since / rule.refillMs)
		: rule.capacity;

	return tokens >= 1
		? { bucket: { tokens: tokens - 1, atMs: nowMs }, allowed: true }
		: { bucket: { tokens, atMs: nowMs }, allowed: false };
};

/** Buckets by key (a session's message kind, a signed-in browser), forgetting the oldest keys past `maxKeys`. */
export class RateLimiter<K extends string> {
	private readonly rules: Record<K, BucketRule>;
	private readonly now: () => number;
	private readonly maxKeys: number;
	private readonly buckets = new Map<string, Bucket>();

	constructor({
		rules,
		now = Date.now,
		maxKeys = 10_000,
	}: {
		rules: Record<K, BucketRule>;
		now?: () => number;
		maxKeys?: number;
	}) {
		this.rules = rules;
		this.now = now;
		this.maxKeys = maxKeys;
	}

	/** True when `key` may do one more `kind` now. */
	allow(kind: K, key = ''): boolean {
		const id = `${kind}:${key}`;
		const { bucket, allowed } = takeToken(this.buckets.get(id), this.rules[kind], this.now());
		this.buckets.delete(id);
		this.buckets.set(id, bucket);
		evictOldest(this.buckets, this.maxKeys);

		return allowed;
	}
}
