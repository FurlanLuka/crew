// Where a task the session opened shows in its stream, pure: after the last line that came before
// the task was made, so it sits by the words that opened it. One made before every line shown goes
// after the first; the newest page is what the API sends, so an older task has no earlier line here.
import type { ApiTask } from '../../api/schema.js';

export const placeTaskCards = (
	items: { id: string; at: number }[],
	tasks: ApiTask[],
): Map<string, ApiTask[]> => {
	const placed = new Map<string, ApiTask[]>();
	const [first] = items;

	if (!first) {
		return placed;
	}

	for (const task of tasks) {
		const created = Date.parse(task.created) || 0;
		const before = items.filter((item) => item.at <= created).at(-1) ?? first;

		placed.set(before.id, [...(placed.get(before.id) ?? []), task]);
	}

	return placed;
};
