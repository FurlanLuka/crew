// What Back walks, pure: the groups that were in play, oldest first. A group brought into play by
// anything but Back goes on top (once: one already in it moves up); Back takes the top off and lands
// on the one under it. So Back runs out, and the phone's own back then leaves the tab.
export const followCentre = (
	stack: string[],
	centre: string | null,
	isBack: boolean,
	live: ReadonlySet<string>,
): string[] => {
	const kept = stack.filter((id) => live.has(id));

	if (!centre) {
		return [];
	}

	if (isBack) {
		const at = kept.lastIndexOf(centre);

		return at === -1 ? [centre] : kept.slice(0, at + 1);
	}

	return kept.at(-1) === centre ? kept : [...kept.filter((id) => id !== centre), centre];
};

// Where Back goes from here: the group under the top, if there is one.
export const backTarget = (stack: string[]): string | null => stack.at(-2) ?? null;
