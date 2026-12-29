import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../../test/support/fake-crew.js';
import type { ChangelogList } from '../../crew/changelog.js';
import type { MaybeAction } from '../workspace/define-tool.js';
import {
	changelogActions,
	describeChangelog,
	toCorrection,
	toPaneData,
} from './changelog-tools.js';

const WORKSTREAM = 'vm1:store-front/main';
const DATA = toPaneData(WORKSTREAM, readGolden<ChangelogList>('changelog-ls.json'));

const idsOf = (actions: MaybeAction[]): string[] =>
	actions.flatMap((each) => (each ? [each.id] : []));

const inEntry = (n: number) => ({ workstream: WORKSTREAM, entry: `${WORKSTREAM}#${n}` });

describe('what the changelog offers', () => {
	it('one in progress → done; one done → continue; both can be corrected', () => {
		const open = idsOf(changelogActions(DATA, inEntry(3)));
		const done = idsOf(changelogActions(DATA, inEntry(1)));

		expect(open).toContain('done');
		expect(open).not.toContain('continue');
		expect(done).toContain('continue');
		expect(done).not.toContain('done');
		expect(done).toEqual(expect.arrayContaining(['rename', 'pick_join', 'delete']));
	});

	it('a removed workstream’s → read and delete only', () => {
		const removed = { ...DATA, isRemoved: true };

		expect(idsOf(changelogActions(removed, inEntry(1)))).toEqual(['list', 'delete', 'open_entry']);
		expect(idsOf(changelogActions(removed, { workstream: WORKSTREAM }))).not.toContain('add');
	});

	it('crew has not answered → nothing to correct', () => {
		const unread = toPaneData(WORKSTREAM, null);

		expect(idsOf(changelogActions(unread, inEntry(1)))).toEqual(['list', 'open_entry']);
	});

	it('earlier conversations → asked for, how far back, and while they are read only stopped', () => {
		const list = { workstream: WORKSTREAM };
		const asking = { ...list, isAddingEarlier: true };
		const reading = { ...DATA, isReading: true };

		expect(idsOf(changelogActions(DATA, list))).toContain('earlier');
		expect(idsOf(changelogActions(DATA, asking))).toEqual(
			expect.arrayContaining(['list', 'read_recent', 'read_all']),
		);
		expect(idsOf(changelogActions(reading, list))).toContain('stop_earlier');
		expect(idsOf(changelogActions(reading, asking))).not.toContain('read_all');
		expect(idsOf(changelogActions({ ...DATA, isRemoved: true }, list))).not.toContain('earlier');
	});

	it('delete → asks first, and says it is final', () => {
		const remove = changelogActions(DATA, inEntry(1)).find((each) => each && each.id === 'delete');

		expect(remove).toMatchObject({ destructive: true });
		expect(remove ? remove.confirm : undefined).toContain("can't be undone");
	});
});

describe('what voice is told', () => {
	it('titles and how they stand → never what was said or summed up', () => {
		const told = JSON.stringify([
			describeChangelog(DATA, { workstream: WORKSTREAM }),
			describeChangelog(DATA, inEntry(1)),
		]);

		expect(told).toContain('Phone alerts for asks');
		expect(told).not.toContain('Send me an alert');
		expect(told).not.toContain('A phone gets an alert');
	});
});

describe('a correction → crew’s command, on its own machine’s ref', () => {
	const base = { workstream: WORKSTREAM, at: WORKSTREAM, n: 2 };
	const ref = 'store-front/main';

	it.each([
		[
			{ ...base, verb: 'add' as const, title: 'Billing' },
			{ type: 'changelog_add', ref, title: 'Billing' },
		],
		[
			{ ...base, verb: 'join' as const, into: 1 },
			{ type: 'changelog_join', ref, n: 2, into: 1 },
		],
		[
			{ ...base, verb: 'split' as const, item: 7 },
			{ type: 'changelog_split', ref, n: 2, item: 7 },
		],
		[
			{ ...base, verb: 'done' as const },
			{ type: 'changelog_done', ref, n: 2 },
		],
		[
			{ ...base, verb: 'close' as const },
			{ type: 'changelog_done', ref, n: 2, unfinished: true },
		],
		[
			{ ...base, verb: 'rm' as const },
			{ type: 'changelog_rm', ref, n: 2, confirm: true },
		],
		[{ ...base, verb: 'rename' as const }, null],
	])('%j', (fields, want) => {
		expect(toCorrection(fields)).toEqual(want as never);
	});
});
