// The one line a session gets ahead of the developer's words: where it is in the changelog and what
// it could go back to. Without it a long session forgets to mark, and cannot name an earlier entry.
// The developer never sees it: a restored conversation has it taken out again.

import { describeEntryState, ENTRY_STATE_WORDS, type EntryState } from '../shared/entry-state.js';

export interface BriefEntry {
	n: number;
	title: string;
	state: EntryState;
	outcome?: string;
	summary?: string;
}

/** What `crew changelog _record` and `_brief` answer. */
export interface Brief {
	current: BriefEntry | null;
	earlier: BriefEntry[];
	related: BriefEntry[];
}

const HEAD = "(crew's changelog: ";
const TAIL = ')\n\n';

const isBriefEntry = (value: unknown): value is BriefEntry =>
	typeof value === 'object' &&
	value !== null &&
	typeof (value as BriefEntry).n === 'number' &&
	typeof (value as BriefEntry).title === 'string' &&
	(value as BriefEntry).state in ENTRY_STATE_WORDS;

const readEntries = (value: unknown): BriefEntry[] =>
	Array.isArray(value) ? value.filter(isBriefEntry) : [];

export const parseBrief = (json: string): Brief | null => {
	try {
		const { current, earlier, related } = JSON.parse(json) as Record<string, unknown>;

		return {
			current: isBriefEntry(current) ? current : null,
			earlier: readEntries(earlier),
			related: readEntries(related),
		};
	} catch {
		return null;
	}
};

const nameOf = ({ n, title }: BriefEntry): string => `E${n} "${title}"`;

const describe = (entry: BriefEntry): string =>
	`${nameOf(entry)} (${describeEntryState(entry.state, entry.outcome)})`;

export const buildReminder = ({ current, earlier, related }: Brief): string => {
	const parts = [
		current
			? `you are on ${current.state === 'done' ? describe(current) : nameOf(current)}.`
			: 'you are on no entry yet.',
		...(earlier.length > 0 ? [`Earlier: ${earlier.map(describe).join(', ')}.`] : []),
		...(related.length > 0
			? [
					`Like this one: ${related.map((entry) => `${describe(entry)}${entry.summary ? `: "${entry.summary}"` : ''}`).join(' ')}`,
				]
			: []),
		'Mark your reply.',
	];

	// One line, so that where it ends is never in doubt
	return `${HEAD}${parts.join(' ').replace(/\s+/g, ' ')}${TAIL}`;
};

export const stripReminder = (prompt: string): string => {
	const end = prompt.startsWith(HEAD) ? prompt.indexOf(TAIL) : -1;

	return end < 0 ? prompt : prompt.slice(end + TAIL.length);
};
