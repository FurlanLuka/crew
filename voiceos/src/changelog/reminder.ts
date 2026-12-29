// The one line a session gets ahead of the developer's words: where it is in the changelog and what
// it could go back to. Without it a long session forgets to mark, and cannot name an earlier entry.
// The developer never sees it: a restored conversation has it taken out again.

export interface BriefEntry {
	n: number;
	title: string;
	state: 'open' | 'left' | 'done';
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
const STATE_WORDS = { open: 'in progress', left: 'left unfinished', done: 'done' } as const;

const isBriefEntry = (value: unknown): value is BriefEntry =>
	typeof value === 'object' &&
	value !== null &&
	typeof (value as BriefEntry).n === 'number' &&
	typeof (value as BriefEntry).title === 'string' &&
	(value as BriefEntry).state in STATE_WORDS;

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

export const buildReminder = ({ current, earlier, related }: Brief): string => {
	const parts = [
		current
			? `you are on ${nameOf(current)}${current.state === 'done' ? ' (done)' : ''}.`
			: 'you are on no entry yet.',
		...(earlier.length > 0
			? [
					`Earlier: ${earlier.map((entry) => `${nameOf(entry)} (${STATE_WORDS[entry.state]})`).join(', ')}.`,
				]
			: []),
		...(related.length > 0
			? [
					`Like this one: ${related.map((entry) => `${nameOf(entry)} (${STATE_WORDS[entry.state]})${entry.summary ? `: "${entry.summary}"` : ''}`).join(' ')}`,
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
