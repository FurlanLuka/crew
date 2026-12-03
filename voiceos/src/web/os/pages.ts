// A session's stream as the big card shows it, pure: the earlier pages the developer asked for and
// the newest page the API sends. The newest page slides as lines arrive; what slid out of it is
// still shown, once, in order.
import type { ApiStreamItem } from '../../api/schema.js';

// kept: every line shown so far, oldest first; newest: the newest page now.
export const mergePages = (kept: ApiStreamItem[], newest: ApiStreamItem[]): ApiStreamItem[] => {
	const fresh = new Set(newest.map((item) => item.id));
	const first = newest[0];
	// What was kept before the newest page's first line, plus anything kept the page no longer holds.
	const start = first ? kept.findIndex((item) => item.id === first.id) : -1;
	const before = (start === -1 ? kept : kept.slice(0, start)).filter((item) => !fresh.has(item.id));

	return [...before, ...newest];
};
