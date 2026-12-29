// A workstream's changelog beside its main session: the list and its search, one entry, and joining
// two. The card reads crew itself (/api/crew), so the pane's data is titles and states alone: what was
// said reaches no voice and no log. Corrections are crew commands, each with crew's own undo.
import { z } from 'zod';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import type { MutationResult } from '../../../shared/os-protocol.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import type { SetupCommand } from '../../../crew/commands.js';
import { countOf } from '../../count.js';
import { describeRefusal, isOk, runCrew } from '../../crew/api.js';
import {
	type ChangelogEntry,
	type ChangelogList,
	type EntryState,
	groupEntries,
	readEntryId,
	toEntryId,
} from '../../crew/changelog.js';
import { ChangelogCard } from '../changelog/ChangelogCard.js';
import { noteCorrection } from '../changelog/changelog-store.js';
import { action, type MaybeAction, param } from '../workspace/define-tool.js';
import { defineMutation, defineTool } from './kit.js';
import { openByRefActions } from './session-tools.js';

// As many as voice is told of: the newest, in the list's order.
const MAX_TOLD = 40;

const changelogFields = z.object({
	// Whose list it is, and goes back to.
	workstream: z.string().min(1),
	// One entry open, by its address (crew/changelog.ts): a search opens other workstreams' too.
	entry: z.string().optional(),
	// Picking the entry it is joined with.
	isJoining: z.boolean().optional(),
	// Words a request searched for.
	words: z.string().optional(),
});

export type ChangelogFields = z.infer<typeof changelogFields>;

export interface NamedEntry {
	n: number;
	title: string;
	state: EntryState;
	isLinked: boolean;
}

export interface ChangelogPaneData {
	name: string;
	isRemoved: boolean;
	// null: crew has not answered.
	entries: NamedEntry[] | null;
}

// The changelog a pane is about: the open entry's, else the workstream's.
export const readAt = (fields: ChangelogFields): string =>
	(fields.entry ? readEntryId(fields.entry)?.at : undefined) ?? fields.workstream;

const toNamed = (entry: ChangelogEntry): NamedEntry => ({
	n: entry.n,
	title: entry.title,
	state: entry.state,
	isLinked: entry.continues !== null,
});

export const toPaneData = (at: string, list: ChangelogList | null): ChangelogPaneData => ({
	name: list?.ref ?? toLocalRef(at),
	isRemoved: list?.removed ?? false,
	entries: list?.entries.map(toNamed) ?? null,
});

const findOpen = (
	data: ChangelogPaneData,
	fields: ChangelogFields,
): { at: string; named: NamedEntry } | null => {
	const address = fields.entry ? readEntryId(fields.entry) : null;
	const named = data.entries?.find((entry) => entry.n === address?.n);

	return address && named ? { at: address.at, named } : null;
};

// --- Corrections ---

const VERBS = ['add', 'rename', 'join', 'split', 'unlink', 'done', 'continue', 'rm'] as const;

const correctionFields = z.object({
	workstream: z.string().min(1),
	at: z.string().min(1),
	verb: z.enum(VERBS),
	n: z.coerce.number().int().positive().optional(),
	title: z.string().trim().min(1).max(200).optional(),
	into: z.coerce.number().int().positive().optional(),
	item: z.coerce.number().int().positive().optional(),
});

type CorrectionFields = z.infer<typeof correctionFields>;

// null: words are missing, which only a request in words can leave out.
export const toCorrection = (fields: CorrectionFields): SetupCommand | null => {
	const { verb, n, title, into, item } = fields;
	const ref = toLocalRef(fields.at);

	if (verb === 'add') {
		return title ? { type: 'changelog_add', ref, title } : null;
	}

	if (!n) {
		return null;
	}

	switch (verb) {
		case 'rename':
			return title ? { type: 'changelog_rename', ref, n, title } : null;
		case 'join':
			return into ? { type: 'changelog_join', ref, n, into } : null;
		case 'split':
			return item ? { type: 'changelog_split', ref, n, item } : null;
		case 'rm':
			return { type: 'changelog_rm', ref, n, confirm: true };
		case 'unlink':
		case 'done':
		case 'continue':
			return { type: `changelog_${verb}`, ref, n };
	}
};

const changedSchema = z.object({ n: z.number(), title: z.string(), change: z.number() });

const SAID: Record<Exclude<CorrectionFields['verb'], 'rm'>, (title: string) => string> = {
	add: (title) => `Added ${title}. Your next message in the main session goes to it.`,
	rename: (title) => `Renamed it to ${title}.`,
	join: (title) => `Joined into ${title}.`,
	split: () => 'Split off as its own entry.',
	unlink: () => 'Removed the link.',
	done: (title) => `Marked ${title} as done.`,
	continue: (title) => `Continuing ${title}. Your next message in the main session goes to it.`,
};

export const correctChangelog = defineMutation({
	name: 'correct-changelog',
	fields: correctionFields,
	run: async ({ fields }): Promise<MutationResult> => {
		const { at, verb, workstream } = fields;
		const command = toCorrection(fields);

		if (!command) {
			return { status: 'conflict', speech: 'Say what to call it.' };
		}

		const reply = await runCrew(readMachine(at), command);

		if (!isOk(reply)) {
			return { status: 'conflict', speech: describeRefusal(reply) };
		}

		noteCorrection();

		if (verb === 'rm') {
			const speech = 'Deleted the entry.';

			return {
				status: 'done',
				speech,
				toast: speech,
				open: changelogView.with({ workstream }),
			};
		}

		const changed = changedSchema.safeParse(reply.json);

		if (!changed.success) {
			return { status: 'done', speech: 'Changed the entry.', toast: 'Changed the entry.' };
		}

		const { n, title, change } = changed.data;
		const speech = SAID[verb](title);

		return {
			status: 'done',
			speech,
			toast: speech,
			undo: undoCorrection.with({ at, change }),
			open:
				verb === 'add'
					? changelogView.with({ workstream })
					: changelogView.with({ workstream, entry: toEntryId({ at, n }) }),
		};
	},
});

export const undoCorrection = defineMutation({
	name: 'undo-changelog',
	fields: z.object({ at: z.string().min(1), change: z.number().int().positive() }),
	run: async ({ fields }): Promise<MutationResult> => {
		const reply = await runCrew(readMachine(fields.at), {
			type: 'changelog_undo',
			ref: toLocalRef(fields.at),
			change: fields.change,
		});

		if (!isOk(reply)) {
			return { status: 'conflict', speech: describeRefusal(reply) };
		}

		noteCorrection();

		return { status: 'done', speech: 'Undone.', toast: 'Undone.' };
	},
});

export const CHANGELOG_MUTATIONS = [correctChangelog, undoCorrection];

// --- The card ---

const TITLE_PARAM = param.text('The title', { question: 'What should it be called?' });

const listActions = (data: ChangelogPaneData, { workstream }: ChangelogFields): MaybeAction[] => [
	action('open', 'Open an entry', changelogView.with({ workstream }), {
		params: { entry: param.entity('The entry, by its title') },
		suggest: false,
		hint: 'one in this list: “open the retry button one”, “what did we do about phone alerts”',
	}),
	action('search', 'Search the changelog', changelogView.with({ workstream }), {
		params: {
			words: param.text('One to three words to look for', { question: 'Search for what?' }),
		},
		suggest: false,
		hint: 'only when asked to search or find something in the changelog',
	}),
	data.entries !== null &&
		!data.isRemoved &&
		action(
			'add',
			'Add an entry',
			correctChangelog.with({ workstream, at: workstream, verb: 'add' }),
			{
				params: { title: TITLE_PARAM },
				said: ['add an entry', 'add entry', 'new entry', 'add to the changelog'],
				suggest: false,
				hint: 'a new entry in the changelog: “add an entry called billing page”',
			},
		),
	data.entries !== null &&
		!data.isRemoved &&
		action(
			'continue_entry',
			'Continue one that was left unfinished',
			correctChangelog.with({ workstream, at: workstream, verb: 'continue' }),
			{
				params: { n: param.text('The entry, by its number') },
				suggest: false,
				hint: 'a click on its row',
			},
		),
];

const entryActions = (data: ChangelogPaneData, fields: ChangelogFields): MaybeAction[] => {
	const { workstream, entry } = fields;
	const open = findOpen(data, fields);

	if (!open || !entry) {
		return [];
	}

	const { at, named } = open;
	const correct = (verb: CorrectionFields['verb']) =>
		correctChangelog.with({ workstream, at, verb, n: named.n });
	const remove = action('delete', 'Delete this entry', correct('rm'), {
		confirm: `Delete “${named.title}”? What was recorded for it goes too, and it can't be undone.`,
		destructive: true,
		suggest: false,
		hint: 'only when asked to delete the entry',
	});

	if (data.isRemoved) {
		return [remove];
	}

	return [
		named.state !== 'done' &&
			action('done', 'Mark this entry as done', correct('done'), {
				suggest: false,
				hint: 'the open entry: “mark it as done”, “that is finished”',
			}),
		named.state !== 'open' &&
			action('continue', 'Continue this entry', correct('continue'), {
				suggest: false,
				hint: 'goes on with this work in the main session: “continue this”, “pick this up again”',
			}),
		action('rename', 'Rename this entry', correct('rename'), {
			params: { title: TITLE_PARAM },
			suggest: false,
			hint: 'the open entry: “rename it to billing page”',
		}),
		named.isLinked &&
			action('unlink', 'Remove the link to the earlier entry', correct('unlink'), {
				suggest: false,
				hint: 'when it is not the same work as the one it continues',
			}),
		(data.entries?.length ?? 0) > 1 &&
			action(
				'pick_join',
				'Join this entry with another',
				changelogView.with({ workstream, entry, isJoining: true }),
				{ suggest: false, hint: 'when one piece of work became two entries' },
			),
		action('join', 'Join with the entry picked', correct('join'), {
			params: { into: param.text('The entry, by its number') },
			suggest: false,
			hint: 'a click on the list of entries',
		}),
		action('split', 'Split the entry at a step', correct('split'), {
			params: { item: param.text('The recorded item it starts from') },
			suggest: false,
			hint: 'a click on a step',
		}),
		remove,
	];
};

export const changelogActions = (
	data: ChangelogPaneData,
	fields: ChangelogFields,
): MaybeAction[] => {
	const { workstream, entry, isJoining } = fields;

	return [
		entry !== undefined &&
			action('list', 'Back to the changelog', changelogView.with({ workstream }), {
				hint: '“back to the changelog”, “show the list”',
			}),
		entry !== undefined &&
			isJoining === true &&
			action('entry', 'Back to the entry', changelogView.with({ workstream, entry }), {
				suggest: false,
			}),
		...(entry === undefined ? listActions(data, fields) : entryActions(data, fields)),
		// From a click: a search finds entries this list does not hold.
		action('open_entry', 'Open an entry by its address', changelogView.with({ workstream }), {
			params: { entry: param.text('The entry') },
			suggest: false,
			hint: 'a click on the card',
		}),
	];
};

export const describeChangelog = (data: ChangelogPaneData, fields: ChangelogFields) => {
	const open = findOpen(data, fields);

	if (fields.entry !== undefined) {
		return {
			title: open?.named.title ?? 'Changelog',
			spokenTitle: 'the changelog entry',
			subtitle: data.name,
			context: {
				pane: fields.isJoining ? 'picking an entry to join with' : 'one changelog entry',
				title: open?.named.title,
				state: open?.named.state,
			},
		};
	}

	const entries = data.entries ?? [];
	const inProgress = groupEntries(entries).open.length;

	return {
		title: 'Changelog',
		spokenTitle: `${data.name}'s changelog`,
		subtitle: `${data.name} · written as you work`,
		summary: data.entries ? `${inProgress} in progress` : '',
		speech:
			data.entries === null
				? `Here's ${data.name}'s changelog.`
				: entries.length === 0
					? 'Nothing in the changelog yet.'
					: `${countOf(entries.length, 'entry', 'entries')}, ${inProgress} in progress.`,
		context: {
			pane: "a workstream's changelog: what was done, newest first",
			workstream: data.name,
			total: data.entries ? entries.length : 'not read yet',
			entries: entries.slice(0, MAX_TOLD).map(({ title, state }) => ({ title, state })),
		},
		entities: entries.slice(0, MAX_TOLD).map((entry) => ({
			id: toEntryId({ at: fields.workstream, n: entry.n }),
			label: `${entry.title} (changelog entry)`,
			spoken: entry.title,
		})),
	};
};

export const changelogView = defineTool({
	name: TOOL.changelog,
	fields: changelogFields,
	...SIDE,
	load: async ({ fields }): Promise<ChangelogPaneData> => {
		const at = readAt(fields);
		const reply = await runCrew(readMachine(at), { type: 'changelog_ls', key: toLocalRef(at) });

		return toPaneData(at, isOk(reply) ? ((reply.json ?? null) as ChangelogList | null) : null);
	},
	describe: ({ data, fields }) => describeChangelog(data, fields),
	actions: ({ data, fields }) => [...changelogActions(data, fields), ...openByRefActions()],
	component: ChangelogCard,
});
