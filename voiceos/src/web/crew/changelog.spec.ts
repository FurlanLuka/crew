import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import {
	canSplitAt,
	type ChangelogEntry,
	type ChangelogList,
	type EarlierConversations,
	describeBackfill,
	countFoldedSteps,
	describePaused,
	describeUnreadable,
	isReadingEarlier,
	listEarlierSpans,
	type ChangelogSearch,
	type ChangelogShown,
	describePlaces,
	describeState,
	describeSummary,
	describeUnread,
	findLastPart,
	findMoment,
	groupEntries,
	listFound,
	listUnsearched,
	machinesFor,
	type Moment,
	nextScopeOf,
	readEntryId,
	toEntryId,
	toMoment,
	toSearchWords,
} from './changelog.js';

const LIST = readGolden<ChangelogList>('changelog-ls.json');
const { entry: SHOWN } = readGolden<ChangelogShown>('changelog-show.json');
const FOUND = readGolden<ChangelogSearch>('changelog-search.json');
const NOW = Date.parse('2026-12-20T12:00:00Z');

const [FIRST] = LIST.entries;

const entry = (patch: Partial<ChangelogEntry> = {}): ChangelogEntry => ({
	...(FIRST as ChangelogEntry),
	...patch,
});

const MACHINES = [
	{ id: 'local', title: 'This Mac', isOffline: false },
	{ id: 'vm1', title: 'studio-mini', isOffline: false },
	{ id: 'vm2', title: 'build-box', isOffline: true },
];

const ANSWERED = { code: 0, stdout: '', stderr: '' };

describe('an entry’s address', () => {
	it.each([
		{ at: 'store-front/main', n: 3 },
		{ at: 'vm1:store-front/main', n: 12 },
		{ at: 'vm1:store-front--main~20261201T093000Z', n: 1 },
	])('%j → the same back', (address) => {
		expect(readEntryId(toEntryId(address))).toEqual(address);
	});

	it.each(['', 'store-front/main', '#3', 'store-front/main#x', 'store-front/main#0'])(
		'%p → none',
		(id) => {
			expect(readEntryId(id)).toBeNull();
		},
	);
});

describe('the list', () => {
	it('crew’s entries → by how they stand, crew’s order kept', () => {
		const groups = groupEntries(LIST.entries);

		expect(groups.open.map(({ n }) => n)).toEqual([3, 2]);
		expect(groups.left).toEqual([]);
		expect(groups.done.map(({ n }) => n)).toEqual([1]);
	});

	it.each([
		[{ closing: true }, 'Wrapping up'],
		[{ active: true }, 'In progress'],
		[{ state: 'left' as const, updated: '2026-12-04T12:00:00Z' }, 'Left unfinished · 4 Dec'],
		[{ state: 'done' as const, outcome: 'Merged', done: '2026-12-04T12:00:00Z' }, 'Merged · 4 Dec'],
		[{ state: 'done' as const, outcome: '', done: '2025-12-04T12:00:00Z' }, 'Done · 4 Dec 2025'],
	])('%j → %s', (patch, want) => {
		expect(describeState(entry(patch), NOW)).toBe(want);
	});

	it('no summary → says so, and does not count what is unread too', () => {
		expect(describeSummary(entry({ places: ['main'] }))).toBe(
			'Not summed up yet: that is done when the work pauses or changes.',
		);
		expect(describeSummary(entry({ places: [] }))).toBe('Nothing recorded yet.');
		expect(describeUnread(entry({ unread: 4 }))).toBeNull();
		expect(describeUnread(entry({ summary: 'Done so far.', unread: 1 }))).toBe(
			'Newer work is not summed up yet',
		);

		const closed = entry({ summary: '', state: 'done', outcome: 'Unfinished' });

		expect(describeSummary(closed)).toBe('Not summed up yet.');
	});

	it.each([
		[[], ''],
		[['main'], 'Main session'],
		[['4', 'main', '7'], 'Task 4, main session and task 7'],
	])('%j → %p', (places, want) => {
		expect(describePlaces(places)).toBe(want);
	});
});

describe('one entry', () => {
	it('one conversation → no last part; a second → where it began', () => {
		const later = SHOWN.items.map((item) =>
			item.seq >= 3 ? { ...item, conversation: 'c0de-2' } : item,
		);

		expect(findLastPart(SHOWN)).toBeNull();
		expect(findLastPart({ ...SHOWN, items: later })).toBe(3);
		expect(findLastPart({ ...SHOWN, items: [] })).toBeNull();
	});

	it('split → anywhere but its first item, or one it does not hold', () => {
		expect(canSplitAt(SHOWN, 1)).toBe(false);
		expect(canSplitAt(SHOWN, 3)).toBe(true);
		expect(canSplitAt(SHOWN, 99)).toBe(false);
	});
});

describe('search', () => {
	it.each([
		['  phone   alerts ', 'phone alerts'],
		['--all secrets', 'all secrets'],
		['- -', ''],
	])('%p → %p', (typed, want) => {
		expect(toSearchWords(typed)).toBe(want);
	});

	it('nothing here → its project next, then everywhere, then no more', () => {
		expect(nextScopeOf('workstream')).toBe('project');
		expect(nextScopeOf('project')).toBe('all');
		expect(nextScopeOf('all')).toBeNull();
	});

	it('a workstream or its project → its own machine alone; everything → all of them', () => {
		const idsFor = (scope: 'project' | 'all') =>
			machinesFor(scope, 'vm1:store-front/main', MACHINES).map(({ id }) => id);

		expect(idsFor('project')).toEqual(['vm1']);
		expect(idsFor('all')).toEqual(['local', 'vm1', 'vm2']);
	});

	it('a match elsewhere → where it is; here → nothing said; a removed one → by its key', () => {
		const [result] = FOUND.results;

		if (!result) {
			throw new Error('the golden finds one');
		}

		const removed = { ...result, removed: true, key: 'store-front--old~20261201T093000Z' };
		const found = listFound({
			reads: [
				{ machine: 'local', reply: ANSWERED, data: { ...FOUND, results: [result, removed] } },
				{ machine: 'vm1', reply: ANSWERED, data: FOUND },
			],
			machines: MACHINES,
			workstream: 'store-front/main',
		});

		expect(found.map(({ id, where }) => [id, where])).toEqual([
			['store-front/main#1', ''],
			['store-front--old~20261201T093000Z#1', 'store-front/main · removed'],
			['vm1:store-front/main#1', 'store-front/main · studio-mini'],
		]);
	});

	it('what could not be searched → named: offline, refused, unreadable', () => {
		const lines = listUnsearched(
			[
				{ machine: 'local', reply: ANSWERED, data: { ...FOUND, unreadable: ['admin--main'] } },
				{
					machine: 'vm1',
					reply: { code: -1, stdout: '', stderr: 'needs an update', reason: 'remote_outdated' },
					data: null,
				},
			],
			MACHINES,
		);

		expect(lines).toEqual([
			'build-box is offline',
			'admin--main could not be read',
			'studio-mini: needs an update',
		]);
	});
});

describe('finding a moment in the stream', () => {
	const moment: Moment = {
		ref: 'store-front/main',
		at: new Date(2_000).toISOString(),
		kind: 'said',
		text: 'The retry button works again.',
		message: 'a1',
	};
	const user = { id: 's1', at: 1_000, kind: 'user', text: 'fix the retry button' };
	const said = {
		id: 's2',
		at: 2_400,
		kind: 'text',
		text: 'The retry  button works again. Tests pass.',
	};
	const tool = { id: 's3', at: 2_010, kind: 'tool' };

	it.each([
		['read back from Claude’s file → by its message', [user, { ...said, id: 'h:a1:0' }], 'h:a1:0'],
		['live → by its words, not the nearest line', [user, tool, said], 's2'],
		['its words are not there, the stream covers it → the nearest', [user, tool], 's3'],
		['the stream begins later → none', [{ ...user, at: 5_000 }], null],
		['an empty stream → none', [], null],
		[
			'the same words later, before the stream reaches back → none',
			[{ ...said, at: 3_600_000 }],
			null,
		],
		['its words a moment later than recorded → those', [said], 's2'],
	])('%s', (_name, items, want) => {
		expect(findMoment(items, moment)).toBe(want);
	});

	it('a task’s item → that task’s session, its machine kept', () => {
		const [item] = SHOWN.items;

		if (!item) {
			throw new Error('the golden has items');
		}

		expect(toMoment('vm1:store-front/main', { ...item, session: '4' }).ref).toBe(
			'vm1:store-front/main#4',
		);
		expect(toMoment('vm1:store-front/main', item).ref).toBe('vm1:store-front/main');
	});
});

describe('earlier conversations', () => {
	const NOW = Date.parse('2026-12-10T12:00:00Z');
	const { conversations } = readGolden<EarlierConversations>('changelog-backfill.json');
	const [old, late] = conversations;

	if (!old || !late) {
		throw new Error('the golden has two');
	}

	it('some of them recent → a choice, the recent ones first', () => {
		const spans = listEarlierSpans([{ ...old, to: '2026-10-01T08:00:00Z' }, late], NOW);

		expect(spans.map(({ id, count }) => [id, count])).toEqual([
			['recent', 1],
			['all', 2],
		]);
	});

	it('all or none of them recent → one option; none at all → nothing to ask', () => {
		expect(listEarlierSpans(conversations, NOW).map(({ id }) => id)).toEqual(['all']);
		expect(listEarlierSpans([{ ...old, to: old.from }], NOW + 90 * 86_400_000)).toHaveLength(1);
		expect(listEarlierSpans([], NOW)).toEqual([]);
	});

	it('being read → how far, and how many could not be', () => {
		const list = readGolden<ChangelogList>('changelog-ls-backfill.json');

		expect(isReadingEarlier(list)).toBe(true);
		expect(isReadingEarlier(LIST)).toBe(false);
		const backfill = { at: '', total: 12, read: 3, failed: 0, left: 9 };

		expect(describeBackfill(backfill, false)).toBe('Reading earlier conversations: 3 of 12 read');
		expect(describeBackfill({ ...backfill, failed: 1, left: 8 }, true)).toBe(
			'Earlier conversations wait too: 3 of 12 read, 1 could not be',
		);
	});

	it('over → says so only when some could not be read', () => {
		const over = { at: '', total: 12, read: 10, failed: 2, left: 0 };

		expect(describeUnreadable(over)).toBe('2 earlier conversations could not be read.');
		expect(describeUnreadable({ ...over, read: 12, failed: 0 })).toBeNull();
		expect(describeUnreadable({ ...over, left: 1 })).toBeNull();
		expect(describeUnreadable(null)).toBeNull();
		// Claude Code deleted one since; or an earlier request left one, and this one none.
		expect(describeUnreadable({ ...over, unreadable: 1 })).toBe(
			'1 earlier conversation could not be read.',
		);
		expect(describeUnreadable({ ...over, failed: 0, unreadable: 1 })).not.toBeNull();
		expect(describeUnreadable({ ...over, unreadable: 0 })).toBeNull();
	});
});

describe('why summaries wait', () => {
	it('crew’s reasons → a line each; one the page does not know → that of an error', () => {
		const reasons = ['limit', 'login', 'missing', 'error'];

		expect(new Set(reasons.map(describePaused)).size).toBe(4);
		expect(describePaused('missing')).toContain('no Claude Code on this machine');
		expect(describePaused('other')).toBe(describePaused('error'));
		expect(describePaused('')).toBeNull();
	});
});

describe('countFoldedSteps', () => {
	it.each([
		[0, 0],
		[8, 0],
		[9, 4],
		[40, 35],
	])('%i steps → %i folded away', (steps, folded) => {
		expect(countFoldedSteps(steps)).toBe(folded);
	});
});
