// A workstream's changelog as the page reads it, pure: crew's --json shapes (pinned by the goldens in
// voiceos/testdata/), how its entries are grouped and said, and where a search looks next.
import { LOCAL_MACHINE, readMachine, refOn, toLocalRef } from '../../shared/machine-ref.js';
import { RECENT_DAYS } from '../../shared/earlier.js';
import type { EntryState } from '../../shared/entry-state.js';
import { countOf, joinNames } from '../count.js';
import { describeRefusal, isOk } from './api.js';
import type { CrewMachine } from './everywhere.js';
import type { MachineRead } from './use-crew-everywhere.js';

export type { EntryState };
export type SearchScope = 'workstream' | 'project' | 'all';

export interface EntryLink {
	n: number;
	title: string;
	summary: string;
	state: EntryState;
	done: string | null;
}

export interface ChangelogEntry {
	n: number;
	title: string;
	summary: string;
	state: EntryState;
	outcome: string;
	started: string;
	updated: string;
	done: string | null;
	continues: EntryLink | null;
	continued_by: EntryLink[];
	// main, or a task's number.
	places: string[];
	// What happened that no summary has read yet.
	unread: number;
	closing: boolean;
	active: boolean;
	latest: string;
}

export interface ChangelogStep {
	at: string;
	kind: string;
	text: string;
	// The recorded item it was read from.
	item: number;
}

export interface ChangelogItem {
	seq: number;
	at: string;
	kind: string;
	text: string;
	session: string;
	conversation: string;
	message: string;
}

export interface ChangelogConversation {
	session: string;
	conversation: string;
	from: string;
	text: string;
}

export interface ChangelogDetail extends ChangelogEntry {
	steps: ChangelogStep[];
	items: ChangelogItem[];
	conversations: ChangelogConversation[];
}

export interface ChangelogList {
	ref: string;
	removed: boolean;
	// Why no summary is being written: limit, login, missing or error; empty while they are.
	paused: string;
	// How far reading earlier conversations is; null: never asked for.
	backfill: Backfill | null;
	entries: ChangelogEntry[];
}

export interface Backfill {
	at: string;
	total: number;
	read: number;
	failed: number;
	left: number;
	// Those no request could read that are still there to try; an older crew does not say.
	unreadable?: number;
}

export interface EarlierConversations {
	ref: string;
	started: boolean;
	// Those the changelog does not have, the oldest first.
	conversations: {
		conversation: string;
		session: string;
		from: string;
		to: string;
		bytes: number;
	}[];
}

export interface ChangelogShown {
	ref: string;
	removed: boolean;
	entry: ChangelogDetail;
}

export interface ChangelogResult extends ChangelogEntry {
	ref: string;
	// The name a removed workstream's changelog is kept under; empty for one that is there.
	key: string;
	removed: boolean;
	match: { where: string; text: string; at: string };
}

export interface ChangelogSearch {
	scope: string;
	results: ChangelogResult[];
	more: number;
	unreadable: string[];
}

// --- An entry's address ---

const ENTRY_MARK = '#';

export interface EntryAddress {
	// Its workstream's ref (or a removed one's key), with its machine.
	at: string;
	n: number;
}

export const toEntryId = ({ at, n }: EntryAddress): string => `${at}${ENTRY_MARK}${n}`;

export const readEntryId = (id: string): EntryAddress | null => {
	const mark = id.lastIndexOf(ENTRY_MARK);
	const n = Number(id.slice(mark + 1));

	return mark > 0 && Number.isInteger(n) && n > 0 ? { at: id.slice(0, mark), n } : null;
};

// --- The list ---

export const groupEntries = <T extends { state: EntryState }>(
	entries: T[],
): Record<EntryState, T[]> => ({
	open: entries.filter((entry) => entry.state === 'open'),
	left: entries.filter((entry) => entry.state === 'left'),
	done: entries.filter((entry) => entry.state === 'done'),
});

// main, or a task's number.
export const describePlace = (place: string): string =>
	place === 'main' ? 'Main session' : `Task ${place}`;

export const describePlaces = (places: string[]): string =>
	joinNames(
		places.map((place, index) =>
			index === 0 ? describePlace(place) : describePlace(place).toLowerCase(),
		),
	);

// The developer's own days, not crew's UTC ones: an evening's work is that evening's.
export const formatLocalDay = (iso: string, now: number): string => {
	const at = new Date(iso);
	const isThisYear = at.getFullYear() === new Date(now).getFullYear();

	return at.toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		...(isThisYear ? {} : { year: 'numeric' }),
	});
};

export const formatMoment = (iso: string, now: number): string =>
	`${formatLocalDay(iso, now)}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

export const describeState = (entry: ChangelogEntry, now: number): string => {
	if (entry.closing) {
		return 'Wrapping up';
	}

	if (entry.state === 'open') {
		return entry.active ? 'In progress' : `In progress · last ${formatMoment(entry.updated, now)}`;
	}

	return entry.state === 'left'
		? `Left unfinished · ${formatLocalDay(entry.updated, now)}`
		: `${entry.outcome || 'Done'} · ${formatLocalDay(entry.done ?? entry.updated, now)}`;
};

export const describeSummary = (entry: ChangelogEntry): string => {
	if (entry.summary) {
		return entry.summary;
	}

	if (entry.places.length === 0) {
		return 'Nothing recorded yet.';
	}

	return entry.state === 'open'
		? 'Not summed up yet: that is done when the work pauses or changes.'
		: 'Not summed up yet.';
};

// Only beside a summary: an entry without one says that instead.
export const describeUnread = (entry: ChangelogEntry): string | null =>
	entry.summary && entry.unread > 0 ? 'Newer work is not summed up yet' : null;

const PAUSED: Record<string, string> = {
	limit: "Summaries wait: your Claude plan's limit is reached. What you do is still recorded.",
	login: 'Summaries wait: Claude Code is not signed in. What you do is still recorded.',
	missing:
		'Summaries wait: there is no Claude Code on this machine. What you do is still recorded.',
	error:
		'Summaries wait: Claude did not answer. crew tries again by itself, and what you do is still recorded.',
};

export const describePaused = (paused: string): string | null =>
	paused ? (PAUSED[paused] ?? PAUSED.error ?? null) : null;

// A long piece of work opens on what happened last, so that what is under its steps stays in reach.
// A few too many are shown: folding them would save less than it hides.
const STEPS_SHOWN = 5;
const STEPS_UNFOLDED = 8;

export const countFoldedSteps = (steps: number): number =>
	steps > STEPS_UNFOLDED ? steps - STEPS_SHOWN : 0;

// --- Conversations held before the changelog ---

export const isReadingEarlier = (list: ChangelogList | null): boolean =>
	(list?.backfill?.left ?? 0) > 0;

export const describeBackfill = ({ total, read, failed }: Backfill, isPaused: boolean): string =>
	[
		isPaused ? 'Earlier conversations wait too' : 'Reading earlier conversations',
		`: ${read} of ${total} read`,
		failed > 0 ? `, ${failed} could not be` : '',
	].join('');

// Once it is over: the history would pass for complete.
export const countUnreadable = (backfill: Backfill | null): number =>
	backfill?.unreadable ?? backfill?.failed ?? 0;

export const describeUnreadable = (backfill: Backfill | null): string | null => {
	const count = countUnreadable(backfill);

	return backfill?.left === 0 && count > 0
		? `${countOf(count, 'earlier conversation')} could not be read.`
		: null;
};

export type EarlierSpan = 'recent' | 'all';

export interface EarlierOption {
	id: EarlierSpan;
	label: string;
	detail: string;
	count: number;
}

const DAY_MS = 24 * 60 * 60_000;

// How far back there is to choose from; one option when the last days hold all or none of them.
export const listEarlierSpans = (
	conversations: EarlierConversations['conversations'],
	now: number,
): EarlierOption[] => {
	const [first] = conversations;

	if (!first) {
		return [];
	}

	const since = now - RECENT_DAYS * DAY_MS;
	const recent = conversations.filter(({ to }) => Date.parse(to) >= since).length;
	const all: EarlierOption = {
		id: 'all',
		label: 'All of them',
		detail: `${countOf(conversations.length, 'conversation')}, from ${formatLocalDay(first.from, now)}`,
		count: conversations.length,
	};

	return recent === 0 || recent === conversations.length
		? [all]
		: [
				{
					id: 'recent',
					label: `The last ${RECENT_DAYS} days`,
					detail: countOf(recent, 'conversation'),
					count: recent,
				},
				all,
			];
};

// --- One entry ---

// The write-up's own word (asked, decided, built, …), capitalised.
export const labelStep = (kind: string): string =>
	`${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;

const ITEM_LABELS: Record<string, string> = {
	you: 'You',
	chose: 'You chose',
	said: 'The session told you',
	note: 'The session noted',
	commit: 'Commit',
	pr: 'Pull request',
	merged: 'Merged',
	released: 'Released',
	agent: 'Agent started',
	agent_done: 'Agent finished',
};

export const labelItem = (kind: string): string => ITEM_LABELS[kind] ?? kind;

export const isYours = (kind: string): boolean => kind === 'you' || kind === 'chose';

// Where the last conversation of an entry began, as the part to split off; null: it had only one.
export const findLastPart = (entry: ChangelogDetail): number | null => {
	const last = entry.items.at(-1);

	if (!last) {
		return null;
	}

	const start = entry.items.findLastIndex(
		(item) => item.session !== last.session || item.conversation !== last.conversation,
	);

	return start < 0 ? null : (entry.items[start + 1]?.seq ?? null);
};

export const canSplitAt = (entry: ChangelogDetail, seq: number): boolean =>
	entry.items.findIndex((item) => item.seq === seq) > 0;

export const sessionRefOf = (at: string, session: string): string =>
	session === 'main' ? at : `${at}#${session}`;

// --- Search ---

const MAX_SEARCH_CHARS = 200;

// A word that starts with a dash would read as a flag of crew's.
export const toSearchWords = (typed: string): string =>
	typed
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[-\s]+/, '')
		.slice(0, MAX_SEARCH_CHARS);

export const nextScopeOf = (scope: SearchScope): SearchScope | null => {
	if (scope === 'workstream') {
		return 'project';
	}

	return scope === 'project' ? 'all' : null;
};

export const projectOf = (workstream: string): string => toLocalRef(workstream).split('/')[0] ?? '';

export const labelScope = (scope: SearchScope, workstream: string): string => {
	if (scope === 'workstream') {
		return 'This workstream';
	}

	return scope === 'project' ? `All of ${projectOf(workstream)}` : 'Everywhere';
};

export interface FoundEntry {
	id: string;
	// Where it is, when that is not the workstream on screen.
	where: string;
	result: ChangelogResult;
}

interface ListFoundParams {
	reads: MachineRead<ChangelogSearch>[];
	machines: CrewMachine[];
	workstream: string;
}

// Every machine's matches, each machine's own order kept: crew ranks them, and its ranks do not
// compare across machines.
export const listFound = ({ reads, machines, workstream }: ListFoundParams): FoundEntry[] =>
	reads.flatMap(({ machine, data }) =>
		(data?.results ?? []).map((result) => {
			const ref = refOn(machine, result.ref);
			const title = machines.find((each) => each.id === machine)?.title ?? machine;

			return {
				id: toEntryId({ at: refOn(machine, result.key || result.ref), n: result.n }),
				where:
					ref === workstream && !result.removed
						? ''
						: [result.ref, machine === LOCAL_MACHINE ? '' : title, result.removed ? 'removed' : '']
								.filter(Boolean)
								.join(' · '),
				result,
			};
		}),
	);

export const countMore = (reads: MachineRead<ChangelogSearch>[]): number =>
	reads.reduce((total, read) => total + (read.data?.more ?? 0), 0);

// Which machines and changelogs the search could not look in: "nothing matches" would be a claim
// about those too.
export const listUnsearched = (
	reads: MachineRead<ChangelogSearch>[],
	machines: CrewMachine[],
): string[] => [
	...machines.filter((each) => each.isOffline).map((each) => `${each.title} is offline`),
	...reads.flatMap(({ machine, reply, data }) => {
		const title = machines.find((each) => each.id === machine)?.title ?? machine;

		return reply && !isOk(reply)
			? [`${title}: ${describeRefusal(reply)}`]
			: (data?.unreadable ?? []).map((key) => `${key} could not be read`);
	}),
];

// The machines a scope looks on: a workstream and its project are on one, everything is on all.
export const machinesFor = (
	scope: SearchScope,
	workstream: string,
	machines: CrewMachine[],
): CrewMachine[] =>
	scope === 'all' ? machines : machines.filter((machine) => machine.id === readMachine(workstream));

// --- Finding a moment again in a session's stream ---

export interface Moment {
	// The session it was in, with its machine.
	ref: string;
	at: string;
	kind: string;
	text: string;
	message: string;
}

export const toMoment = (at: string, item: ChangelogItem): Moment => ({
	ref: sessionRefOf(at, item.session),
	at: item.at,
	kind: item.kind,
	text: item.text,
	message: item.message,
});

interface StreamMoment {
	id: string;
	at: number;
	kind: string;
	text?: string;
}

const SAME_WORDS_CHARS = 60;
// The page's clock and the recorder's tell the same moment a little differently.
const SAME_MOMENT_MS = 2 * 60_000;

const toPlain = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

const isSameMoment = (item: StreamMoment, moment: Moment): boolean => {
	const kind = isYours(moment.kind) ? 'user' : 'text';
	const start = toPlain(moment.text).slice(0, SAME_WORDS_CHARS);

	return item.kind === kind && start !== '' && toPlain(item.text ?? '').includes(start);
};

// By its message's id where the stream was read back from Claude's file, by its words where it came
// live, else what was on screen then. null: the stream does not reach back to it.
export const findMoment = (items: StreamMoment[], moment: Moment): string | null => {
	const at = Date.parse(moment.at);
	const byId = items.find(
		(item) => item.id === `h:${moment.message}` || item.id.startsWith(`h:${moment.message}:`),
	);

	if (byId) {
		return byId.id;
	}

	const nearestOf = (some: StreamMoment[]): StreamMoment | undefined =>
		some.reduce<StreamMoment | undefined>(
			(best, item) => (!best || Math.abs(item.at - at) < Math.abs(best.at - at) ? item : best),
			undefined,
		);
	const [first] = items;
	const isCovered = first !== undefined && first.at <= at;
	const same = nearestOf(items.filter((item) => isSameMoment(item, moment)));

	// Short words ("yes") come again and again: before the stream reaches back, a match is another's.
	if (same && (isCovered || Math.abs(same.at - at) <= SAME_MOMENT_MS)) {
		return same.id;
	}

	return isCovered ? (nearestOf(items)?.id ?? null) : null;
};
