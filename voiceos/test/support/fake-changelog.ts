// The fake crew's changelogs, by ref: crew's goldens to start with, changed by the page's corrections as
// crew changes them, in as much as a page test can see. Undo is the whole file put back.
import type { SetupCommand } from '../../src/crew/commands.js';
import type {
	ChangelogDetail,
	ChangelogEntry,
	ChangelogList,
	ChangelogResult,
	ChangelogShown,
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
		.filter(([ref]) => isIn(ref))
		.flatMap(([ref, entries]) =>
			entries.flatMap((entry): ChangelogResult[] => {
				const text = [entry.title, entry.summary, ...entry.items.map((item) => item.text)].join(
					' ',
				);

				return words.every((word) => text.toLowerCase().includes(word))
					? [
							{
								ref,
								key: '',
								removed: false,
								...toListed(entry),
								match: { where: 'title', text: entry.title, at: entry.started },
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

export const createFakeChangelog = (files: FakeChangelogs) => {
	const undos = new Map<string, { change: number; entries: ChangelogDetail[] }>();
	let changes = 0;

	// What the command does to the entries, and the one it is about; null: it names none.
	const correct = (
		entries: ChangelogDetail[],
		command: ChangelogCommand,
	): { entry: ChangelogDetail; what: string } | null => {
		const next = Math.max(0, ...entries.map((entry) => entry.n)) + 1;

		if (command.type === 'changelog_add') {
			const entry = newEntry(next, command.title);

			entries.unshift(entry);

			return { entry, what: 'Added' };
		}

		const entry = 'n' in command ? entries.find((each) => each.n === command.n) : undefined;

		if (!entry) {
			return null;
		}

		switch (command.type) {
			case 'changelog_rename':
				entry.title = command.title;

				return { entry, what: 'Renamed' };
			case 'changelog_done':
				Object.assign(entry, { state: 'done', outcome: 'Done', done: new Date().toISOString() });

				return { entry, what: 'Marked as done' };
			case 'changelog_unlink':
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
					return null;
				}

				into.items.push(...entry.items);
				entries.splice(entries.indexOf(entry), 1);

				return { entry: into, what: 'Joined' };
			}
			case 'changelog_split': {
				const at = entry.items.findIndex((item) => item.seq === command.item);
				const part = { ...newEntry(next, `${entry.title}, later part`) };

				part.items = entry.items.splice(at);
				part.steps = entry.steps.filter((step) => step.item >= command.item);
				entry.steps = entry.steps.filter((step) => step.item < command.item);
				entries.unshift(part);

				return { entry: part, what: 'Split' };
			}

			default:
				return null;
		}
	};

	return (command: ChangelogCommand): Answer => {
		if (command.type === 'changelog_search') {
			return search(files, command);
		}

		const ref = ('key' in command ? command.key : 'ref' in command ? command.ref : null) ?? REF;
		const entries = files[ref] ?? [];

		switch (command.type) {
			case 'changelog_ls':
				return { json: { ref, removed: false, paused: '', entries: entries.map(toListed) } };
			case 'changelog_show': {
				const entry = entries.find((each) => each.n === command.n);

				return entry
					? { json: { ref, removed: false, entry } }
					: { refuse: `${ref} has no entry ${command.n}` };
			}
			case 'changelog_rm':
				files[ref] = entries.filter((entry) => entry.n !== command.n);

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

				if (!changed) {
					return { refuse: `${ref} has no such entry` };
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
