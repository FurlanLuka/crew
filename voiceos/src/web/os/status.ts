// This Mac's Claude usage as the tab words it, pure: a few words for the bar, a sentence for Settings.
import type { ApiStatus } from '../../api/schema.js';

type Usage = ApiStatus['usage'];

const partsOf = ({ sevenDay, fiveHour }: Usage, week: string, hours: string): string[] => [
	...(sevenDay === null ? [] : [`${week} ${sevenDay}%`]),
	...(fiveHour === null ? [] : [`${hours} ${fiveHour}%`]),
];

// "week 40% · 5h 12%"; null before Claude has said.
export const describeUsageShort = (usage: Usage | undefined): string | null =>
	(usage && partsOf(usage, 'week', '5h').join(' · ')) || null;

export const describeUsage = (usage: Usage | undefined): string | null =>
	(usage && partsOf(usage, 'This week', '5-hour window').join(' · ')) || null;
