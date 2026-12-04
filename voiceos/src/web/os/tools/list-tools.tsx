// The lists the big card can show, as generative-ui collections: every task, every machine's
// sessions, and what needs you; and a search that opens the one session a name matches. Opening a
// row starts a new group, so the list waits in the history on the left.
import { action, param } from '@furlanluka/gen-ui-react/define-tool';
import { z } from 'zod';
import { countOf } from '../../count.js';
import { ListCard } from '../ListCard.js';
import { groupSessions, groupTasks, type ListGroup, type ListRow } from '../lists.js';
import { NeedsCard } from '../NeedsCard.js';
import { listNeeds, type NeedRow } from '../needs.js';
import type { Overview } from '../os-context.js';
import { FindCard } from '../FindCard.js';
import { defineCollection, defineTool } from './kit.js';
import { activateSession, taskVerb } from './mutations.js';
import { SIDE, TOOL } from '../../../shared/genui-tools.js';
import { loadOverview } from './overview.js';
import { openByRefActions, openRef } from './session-tools.js';

export interface ListPaneData {
	groups: ListGroup[];
}

export const toTasksList = (overview: Overview): ListPaneData => ({
	groups: groupTasks(overview.tasks, overview.machines),
});

export const toSessionsList = (overview: Overview): ListPaneData => ({
	groups: groupSessions({ ...overview }),
});

const rowsOf = (data: ListPaneData): ListRow[] => data.groups.flatMap((group) => group.rows);

// A row not started yet starts (a task) or is activated (a workstream) first, then opens in place.
const rowActions = (data: ListPaneData) =>
	rowsOf(data).map((row) =>
		row.action === 'start'
			? action(
					`start:${row.id}`,
					`Start ${row.title}`,
					taskVerb.with({ ref: row.id, title: row.title, verb: 'start' }),
					{
						suggest: false,
					},
				)
			: row.action === 'activate' &&
				action(
					`activate:${row.id}`,
					`Activate ${row.title}`,
					activateSession.with({ ref: row.id, label: row.title }),
					{
						suggest: false,
					},
				),
	);

const listRows = {
	items: rowsOf,
	id: (row: ListRow) => row.id,
	label: (row: ListRow) => row.title,
	hint: (_row: ListRow, index: number) => `row ${index + 1}`,
	line: (row: ListRow) => `${row.title} (${row.state})`,
	open: (row: ListRow) => openRef(row.screen.ref),
	placement: 'new' as const,
};

const needsCount = (data: ListPaneData): number =>
	rowsOf(data).filter((row) => row.tone === 'needs').length;

// "This Mac and studio-mini", "This Mac, studio-mini and build-box".
export const joinNames = (names: string[]): string =>
	names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export interface ListView {
	tool: string;
	title: string;
	// What it lists, in words: every task's, or the machines it shows.
	subtitle: (data: ListPaneData) => string;
	pane: string;
	noun: string;
	empty: string;
	hint: string;
	build: (overview: Overview) => ListPaneData;
}

// The two lists the big card shows: the tools and the card read the same table.
export const LIST_VIEWS: Record<'tasks' | 'sessions', ListView> = {
	tasks: {
		tool: TOOL.allTasks,
		title: 'All tasks',
		subtitle: () => 'every workstream, every machine · newest first',
		pane: 'every open task',
		noun: 'open task',
		empty: 'No tasks yet.',
		hint: 'Say which to open: “open the checkout task”',
		build: toTasksList,
	},
	sessions: {
		tool: TOOL.sessions,
		title: 'Sessions',
		subtitle: (data) => joinNames(data.groups.map((group) => group.head)),
		pane: "every machine's sessions",
		noun: 'session',
		empty: 'No sessions yet. Make a workstream in Set up.',
		hint: 'Say which to open: “open store-front”',
		build: toSessionsList,
	},
};

export const listViewOf = (tool: string): ListView =>
	tool === TOOL.allTasks ? LIST_VIEWS.tasks : LIST_VIEWS.sessions;

const listTool = (view: ListView) =>
	defineCollection({
		name: view.tool,
		load: async ({ api }) => view.build(await loadOverview(api)),
		describe: ({ data }) => ({
			title: view.title,
			subtitle: view.subtitle(data),
			summary: `${countOf(rowsOf(data).length, view.noun)}`,
			speech: `${countOf(rowsOf(data).length, view.noun)}${needsCount(data) > 0 ? `, ${countOf(needsCount(data), 'needs', 'need')} you` : ''}.`,
			context: { pane: view.pane, total: rowsOf(data).length, needYou: needsCount(data) },
		}),
		rows: listRows,
		actions: ({ data }) => [...rowActions(data), needsAction(), ...openByRefActions()],
		component: ListCard,
	});

export const allTasks = listTool(LIST_VIEWS.tasks);
export const sessionsList = listTool(LIST_VIEWS.sessions);

export interface NeedsPaneData {
	rows: NeedRow[];
}

export const toNeedsList = (overview: Overview): NeedsPaneData => ({ rows: listNeeds(overview) });

// A row opens the session that answers it (a failing server's: its workstream's, where Dev servers
// has Fix), as the big card.
const openNeed = (row: NeedRow) => openRef(row.screen.ref);

// Beside whatever is open: what needs you, from anywhere.
export const needsAction = () =>
	action('needs', 'Show what needs me', needsYou, {
		placement: 'beside',
		hint: 'beside this card',
	});

export const needsYou = defineCollection({
	name: TOOL.needsYou,
	...SIDE,
	load: async ({ api }) => toNeedsList(await loadOverview(api)),
	describe: ({ data }) => ({
		title: 'Needs you',
		spokenTitle: 'what needs you',
		subtitle: 'Oldest first · open one to answer it',
		summary: `${data.rows.length} waiting`,
		speech:
			data.rows.length === 0
				? 'Nothing needs you right now.'
				: `${countOf(data.rows.length, 'thing needs', 'things need')} you.`,
		context: { pane: 'everything waiting on the developer, oldest first', total: data.rows.length },
	}),
	rows: {
		items: (data) => data.rows,
		id: (row) => row.id,
		label: (row) => row.title,
		hint: (_row, index) => `row ${index + 1}`,
		line: (row) => `${row.title} (${row.sub})`,
		open: openNeed,
		placement: 'new',
	},
	// A deep link lands through the pane in play, which may be this one (opening.ts).
	actions: () => openByRefActions(),
	component: NeedsCard,
});

export interface FindPaneData {
	matches: { ref: string; title: string; sub: string }[];
}

const normal = (text: string): string =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9#]+/g, ' ')
		.trim();

// Every session and open task whose name, or ref, holds the words said.
export const findSessions = (overview: Overview, name: string): FindPaneData['matches'] => {
	const wanted = normal(name);
	const candidates = [
		...overview.sessions
			.filter((session) => session.kind === 'main' || session.kind === 'chat')
			.map((session) => ({ ref: session.ref, title: session.label, sub: 'session' })),
		...overview.tasks
			.filter((task) => !task.isClosed)
			.map((task) => ({ ref: task.ref, title: task.title, sub: `task #${task.n}` })),
	];

	return wanted
		? candidates.filter(
				(each) => normal(each.title).includes(wanted) || normal(each.ref).includes(wanted),
			)
		: [];
};

export const findSession = defineTool({
	name: TOOL.findSession,
	fields: z.object({ name: z.string() }),
	load: async ({ fields, api }): Promise<FindPaneData> => ({
		matches: findSessions(await loadOverview(api), fields.name),
	}),
	// One match opens it in place of the search.
	redirect: ({ data }) => {
		const [only, ...others] = data.matches;

		return only && others.length === 0 ? openRef(only.ref) : undefined;
	},
	describe: ({ data, fields }) => ({
		title: `“${fields.name}”`,
		spokenTitle: `the sessions matching ${fields.name}`,
		subtitle: `${data.matches.length} found`,
		speech:
			data.matches.length === 0
				? `No session is called ${fields.name}.`
				: `${countOf(data.matches.length, 'match', 'matches')}.`,
		context: { pane: 'sessions and tasks found by name', total: data.matches.length },
		entities: data.matches.map((match) => ({
			id: match.ref,
			label: `${match.title} (${match.sub})`,
			spoken: match.title,
		})),
	}),
	actions: ({ data }) => [
		...data.matches.map((match, index) =>
			action(`open:${match.ref}`, `Open ${match.title}`, openRef(match.ref), {
				placement: 'new',
				hint: `match ${index + 1}`,
			}),
		),
		...openByRefActions(),
	],
	component: FindCard,
});

// What a search takes when said: the name, as the developer said it.
export const FIND_PARAMS = { name: param.text('The session, workstream or task name') };
