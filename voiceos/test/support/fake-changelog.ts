// The fake crew's changelogs, by ref: crew's goldens to start with, changed by the page's corrections as
// crew changes them, in as much as a page test can see. Undo is the whole file put back.
import type { SetupCommand } from '../../src/crew/commands.js';
import type {
	Backfill,
	ChangelogDetail,
	ChangelogEntry,
	ChangelogList,
	ChangelogResult,
	ChangelogShown,
	EarlierConversations,
} from '../../src/web/crew/changelog.js';

export type ChangelogCommand = Extract<SetupCommand, { type: `changelog_${string}` }>;

export type FakeChangelogs = Record<string, ChangelogDetail[]>;

type Answer = { json: unknown } | { line: string } | { refuse: string };

const REF = 'store-front/main';

export const seedChangelogs = (list: ChangelogList, shown: ChangelogShown): FakeChangelogs => ({
	[REF]: list.entries.map((entry) =>
		entry.n === shown.entry.n ? shown.entry : { ...entry, steps: [], items: [], conversations: [] },
	),
});

// crew keeps a removed workstream's changelog under a key of its own: <project>--<name>~<time>.
const isRemovedKey = (key: string): boolean => key.includes('~');

const refOf = (key: string): string =>
	isRemovedKey(key) ? key.replace(/~.*/, '').replace('--', '/') : key;

const toListed = ({ steps, items, conversations, ...entry }: ChangelogDetail): ChangelogEntry =>
	entry;

const linkTo = (entry: ChangelogDetail) => ({
	n: entry.n,
	title: entry.title,
	summary: entry.summary,
	state: entry.state,
	done: entry.done,
});

const search = (
	files: FakeChangelogs,
	command: Extract<ChangelogCommand, { type: 'changelog_search' }>,
): Answer => {
	const words = command.words.toLowerCase().split(' ');
	const [project = ''] = (command.ref ?? '').split('/');

	const isIn = (ref: string): boolean =>
		command.scope === 'all' ||
		(command.scope === 'project' ? ref.startsWith(`${project}/`) : ref === command.ref);

	const results = Object.entries(files)
		.filter(([key]) => isIn(refOf(key)))
		.flatMap(([key, entries]) =>
			entries.flatMap((entry): ChangelogResult[] => {
				const fields = [
					{ where: 'title', text: entry.title, at: entry.started },
					{ where: 'summary', text: entry.summary, at: entry.updated },
					...entry.items.map(({ text, at }) => ({ where: 'message', text, at })),
				];
				const holds = (word: string): boolean =>
					fields.some(({ text }) => text.toLowerCase().includes(word));
				const match = fields.find(({ text }) => text.toLowerCase().includes(words[0] ?? ''));

				return match && words.every(holds)
					? [
							{
								ref: refOf(key),
								key: isRemovedKey(key) ? key : '',
								removed: isRemovedKey(key),
								...toListed(entry),
								match,
							},
						]
					: [];
			}),
		);

	return { json: { scope: command.scope, results, more: 0, unreadable: [] } };
};

const newEntry = (n: number, title: string): ChangelogDetail => {
	const now = new Date().toISOString();

	return {
		n,
		title,
		summary: '',
		state: 'open',
		outcome: '',
		started: now,
		updated: now,
		done: null,
		continues: null,
		continued_by: [],
		places: [],
		unread: 0,
		closing: false,
		active: true,
		latest: '',
		steps: [],
		items: [],
		conversations: [],
	};
};

const DAY_MS = 24 * 60 * 60_000;

// One over long ago, one of these days.
const listEarlier = (): EarlierConversations['conversations'] =>
	[90, 3].map((days) => {
		const from = new Date(Date.now() - days * DAY_MS).toISOString();

		return { conversation: `past-${days}`, session: 'main', from, to: from, bytes: 2048 };
	});

export const createFakeChangelog = (files: FakeChangelogs) => {
	const backfills = new Map<string, Backfill>();
	const undos = new Map<string, { change: number; entries: ChangelogDetail[] }>();
	let changes = 0;

	// What the command does to the entries, and the one it is about; else crew's refusal.
	const correct = (
		entries: ChangelogDetail[],
		command: ChangelogCommand,
	): { entry: ChangelogDetail; what: string } | string => {
		const next = Math.max(0, ...entries.map((entry) => entry.n)) + 1;

		if (command.type === 'changelog_add') {
			const entry = newEntry(next, command.title);

			entries.unshift(entry);

			return { entry, what: 'Added' };
		}

		const entry = 'n' in command ? entries.find((each) => each.n === command.n) : undefined;

		if (!entry) {
			return `no entry ${'n' in command ? command.n : ''} in this changelog`;
		}

		switch (command.type) {
			case 'changelog_rename':
				entry.title = command.title;

				return { entry, what: 'Renamed' };
			case 'changelog_done':
				if (entry.state === 'done') {
					return `entry ${entry.n} is done already`;
				}

				if (command.unfinished) {
					Object.assign(entry, { state: 'done', outcome: 'Unfinished', done: entry.updated });

					return { entry, what: 'Closed as unfinished' };
				}

				Object.assign(entry, { state: 'done', outcome: 'Done', done: new Date().toISOString() });

				return { entry, what: 'Marked as done' };
			case 'changelog_unlink':
				if (!entry.continues) {
					return `entry ${entry.n} continues no other`;
				}

				entry.continues = null;

				return { entry, what: 'Link removed' };
			case 'changelog_continue': {
				if (entry.state !== 'done') {
					entry.state = 'open';

					return { entry, what: 'Continued' };
				}

				const again = { ...newEntry(next, entry.title), continues: linkTo(entry) };

				entry.continued_by.push(linkTo(again));
				entries.unshift(again);

				return { entry: again, what: 'Continued' };
			}
			case 'changelog_join': {
				const into = entries.find((each) => each.n === command.into);

				if (!into) {
					return `no entry ${command.into} in this changelog`;
				}

				if (into === entry) {
					return 'an entry cannot be joined with itself';
				}

				into.items.push(...entry.items);
				entries.splice(entries.indexOf(entry), 1);

				return { entry: into, what: 'Joined' };
			}
			case 'changelog_split': {
				const at = entry.items.findIndex((item) => item.seq === command.item);

				if (at < 1) {
					return at < 0
						? `entry ${entry.n} has no item ${command.item}`
						: 'that is where the entry begins: there is nothing before it to keep';
				}

				const items = entry.items.splice(at);
				const words = items.find((item) => item.kind === 'you')?.text;
				const { state, outcome, done, places, active } = entry;
				const part = {
					...newEntry(next, words ?? entry.title),
					...{ state, outcome, done, places, active },
				};

				entry.active = false;
				entry.closing = entry.state === 'open';
				part.items = items;
				part.steps = entry.steps.filter((step) => step.item >= command.item);
				entry.steps = entry.steps.filter((step) => step.item < command.item);
				entries.unshift(part);

				return { entry: part, what: 'Split' };
			}

			default:
				return `unknown command ${command.type}`;
		}
	};

	return (command: ChangelogCommand): Answer => {
		if (command.type === 'changelog_search') {
			return search(files, command);
		}

		const key = 'key' in command ? command.key : command.ref;
		const ref = refOf(key);
		const removed = isRemovedKey(key);
		const entries = files[key] ?? [];
		const isRead = command.type === 'changelog_ls' || command.type === 'changelog_show';

		if (removed && !isRead && command.type !== 'changelog_rm') {
			return {
				refuse: `${key} is a removed workstream's changelog: it can be read (ls, show, search) and deleted (rm), nothing else`,
			};
		}

		switch (command.type) {
			case 'changelog_ls':
				return {
					json: {
						ref,
						removed,
						paused: '',
						backfill: backfills.get(ref) ?? null,
						entries: entries.map(toListed),
					},
				};
			case 'changelog_backfill': {
				const conversations = listEarlier().slice(command.since ? 1 : 0);
				const total = conversations.length;

				if (!command.dry_run) {
					backfills.set(ref, {
						at: new Date().toISOString(),
						...{ total, read: 0, failed: 0, left: total, unreadable: 0 },
					});
				}

				return { json: { ref, started: !command.dry_run, conversations } };
			}
			case 'changelog_backfill_stop': {
				const backfill = backfills.get(ref);

				if (!backfill?.left) {
					return { refuse: 'no earlier conversations are being read' };
				}

				const { left } = backfill;

				Object.assign(backfill, { total: backfill.total - left, left: 0 });

				return { line: `Stopped: ${left} conversations left unread\n` };
			}
			case 'changelog_show': {
				const entry = entries.find((each) => each.n === command.n);

				return entry
					? { json: { ref, removed, entry } }
					: { refuse: `no entry ${command.n} in ${ref}'s changelog` };
			}
			case 'changelog_rm':
				files[key] = entries.filter((entry) => entry.n !== command.n);
				// Its words could be in the way back
				undos.delete(key);

				return { line: `Deleted entry ${command.n}\n` };
			case 'changelog_undo': {
				const undo = undos.get(ref);

				if (undo?.change !== command.change) {
					return { refuse: 'something else was corrected since' };
				}

				files[ref] = undo.entries;
				undos.delete(ref);

				return { line: 'Undone: the last correction\n' };
			}

			default: {
				const before = structuredClone(entries);
				const changed = correct(entries, command);

				if (typeof changed === 'string') {
					return { refuse: changed };
				}

				files[ref] = entries;
				changes += 1;
				undos.set(ref, { change: changes, entries: before });

				const { entry, what } = changed;

				return { json: { ref, n: entry.n, title: entry.title, what, change: changes } };
			}
		}
	};
};
