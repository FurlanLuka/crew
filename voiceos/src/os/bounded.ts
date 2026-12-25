type Bounded = Map<unknown, unknown> | Set<unknown> | unknown[];

/** Drops the oldest entries (insertion order) until at most `max` are left. */
export const evictOldest = (items: Bounded, max: number): void => {
	if (Array.isArray(items)) {
		items.splice(0, Math.max(0, items.length - max));

		return;
	}

	for (const key of items.keys()) {
		if (items.size <= max) {
			return;
		}

		items.delete(key);
	}
};
