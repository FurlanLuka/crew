// A session's stream as the big card shows it, pure: the earlier pages the developer asked for and
// the newest page the API sends. The newest page slides as lines arrive; what slid out of it is
// still shown, once, in order.
import type { ApiStreamItem } from '../../api/schema.js';

// kept: every line shown so far, oldest first; newest: the newest page now. null: the newest page
// starts past everything kept (it jumped more than a page), so the lines between are not known:
// what was kept goes, and the newest page shows with its own cursor to load them.
export const mergePages = (
	kept: ApiStreamItem[],
	newest: ApiStreamItem[],
): ApiStreamItem[] | null => {
	const first = newest[0];

	if (!first || kept.length === 0) {
		return first ? newest : kept;
	}

	const start = kept.findIndex((item) => item.id === first.id);

	return start === -1 ? null : [...kept.slice(0, start), ...newest];
};
