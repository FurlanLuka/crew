// The lists the big card can show, as collections: every task, the active sessions as
// Chat groups them (the inactive ones on request), and what needs you; and a search that opens the one
// session a name matches. Opening a row starts a new group, so the list waits in the history on the
// left.
import { action, param } from '../workspace/define-tool.js';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import type { ApiSessionSummary } from '../../../api/schema.js';
import { toLocalRef } from '../../../shared/machine-ref.js';
import { z } from 'zod';
import { countOf, joinNames } from '../../count.js';
import { ListCard } from '../ListCard.js';
import {
	groupSessions,
	groupTasks,
	type ListGroup,
	type ListRow,
	type SessionsListing,
	type SessionsQuery,
} from '../lists.js';
import { NeedsCard } from '../NeedsCard.js';
import { isOffline } from '../../../api/needs.js';
import {
	lookOfSession,
	machineTitle,
	stateOfTask,
	type Tone,
	toneOfTask,
	isManaged,
} from '../look.js';
import { listNeeds, type NeedRow } from '../needs.js';
import type { Overview } from '../os-context.js';
import { FindCard } from '../FindCard.js';
import { defineCollection, defineTool } from './kit.js';
import { activateSession, taskVerb } from './mutations.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { loadOverview } from './overview.js';
import { openByRefActions, openRef } from './session-tools.js';
import { groupDetails, sessionDetails, startAction } from './manage-tools.js';
import { closeNowActions, closeTasksAction, withOwnNumber } from './task-tools.js';
import { closedTasksAction } from './task-views.js';

export interface ListPaneData {
	groups: ListGroup[];
	// Sessions only: what the list holds beyond its rows (the groups it names, what is hidden).
	sessions?: Omit<SessionsListing, 'groups'>;
}

export const toTasksList = (overview: Overview): ListPaneData => ({
	groups: groupTasks(overview.tasks, overview.machines),
});

export const toSessionsList = (overview: Overview, query: SessionsQuery = {}): ListPaneData => {
	const { groups, ...sessions } = groupSessions({ ...overview }, query);

	return { groups, sessions };
};

const rowsOf = (data: ListPaneData): ListRow[] => data.groups.flatMap((group) => group.rows);

// A row not started yet starts (a task) or is activated (a workstream) first, then opens in place.
const rowActions = (data: ListPaneData) =>
	rowsOf(data).map((row) =>
		row.action === 'start'
			? action(
					`start:${row.id}`,
					`${row.task?.hasRun ? 'Continue' : 'Start'} ${row.title}`,
					taskVerb.with({
						ref: row.id,
						title: row.title,
						verb: 'start',
						...(row.task?.hasRun ? { hasRun: true } : {}),
					}),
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
	// A task by its own number, never its place in the list.
	hint: (row: ListRow, index: number) =>
		row.task ? `task ${row.task.n} in ${row.task.workstream}` : `row ${index + 1}`,
	line: (row: ListRow) => `${row.title} (${row.state})`,
	open: (row: ListRow) => openRef(row.screen.ref),
	placement: 'new' as const,
};

const needsCount = (data: ListPaneData): number =>
	rowsOf(data).filter((row) => row.tone === 'needs').length;

// What the sessions list holds, in words: "work, personal and other · 2 inactive hidden".
const describeSessionsSubtitle = (data: ListPaneData): string => {
	const sessions = data.sessions;
	const heads = joinNames(data.groups.filter((group) => !group.isCrew).map((group) => group.head));
	const hidden = sessions ? sessions.total - sessions.active : 0;

	if (sessions?.only) {
		return `Group · ${countOf(rowsOf(data).length, 'session')}`;
	}

	if (!sessions || sessions.isShowingAll) {
		return heads;
	}

	return hidden > 0 ? [heads, `${hidden} inactive hidden`].filter(Boolean).join(' · ') : heads;
};

export interface ListView {
	tool: string;
	title: string;
	// What it lists, in words: every task's, or the machines it shows.
	subtitle: (data: ListPaneData) => string;
	pane: string;
	noun: string;
	empty: string;
	hint: string;
	build: (overview: Overview, query?: SessionsQuery) => ListPaneData;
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
		hint: 'Say “open the checkout task” or “close task 4”',
		build: toTasksList,
	},
	sessions: {
		tool: TOOL.sessions,
		title: 'Sessions',
		subtitle: (data) => describeSessionsSubtitle(data),
		pane: 'the active sessions, by group',
		noun: 'active session',
		empty: 'No active sessions.',
		hint: 'Say which to open: “open store-front”, or a group: “show the work group”',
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
		actions: ({ data }) => [
			...rowActions(data),
			...(view.tool === TOOL.allTasks
				? [
						closeTasksAction(null),
						closedTasksAction(null),
						...closeNowActions(
							withOwnNumber(
								rowsOf(data).flatMap((row) =>
									row.task ? [{ ref: row.id, title: row.title, ...row.task }] : [],
								),
							),
						),
					]
				: []),
			needsAction(),
			...openByRefActions(),
		],
		component: ListCard,
	});

export const allTasks = listTool(LIST_VIEWS.tasks);

const sessionsFields = z.object({
	// A group of Chat's, by id or by name as said.
	group: z.string().optional(),
	// The inactive sessions too.
	all: z.boolean().optional(),
});

// What voice is told and says about the sessions list: the groups by name, so "open my work sessions"
// finds one, and what is hidden.
const describeSessions = (data: ListPaneData) => {
	const sessions = data.sessions;
	const rows = rowsOf(data);
	const needs = needsCount(data);
	const groups = sessions?.named.map((group) => group.name) ?? [];
	const needsLine = needs > 0 ? `, ${countOf(needs, 'needs', 'need')} you` : '';
	const missing = sessions?.missing
		? `No group is called ${sessions.missing}, so here are all of them. `
		: '';
	const shown = sessions?.only
		? `${countOf(rows.length, 'session')} in ${sessions.only.name}`
		: sessions?.isShowingAll
			? `${countOf(sessions.total, 'session')}, ${sessions.active} active`
			: `${countOf(sessions?.active ?? rows.length, 'active session')}${groups.length > 0 ? ` in ${countOf(groups.length, 'group')}: ${joinNames(groups)}` : ''}`;

	return {
		title: sessions?.only ? sessions.only.name : LIST_VIEWS.sessions.title,
		spokenTitle: sessions?.only ? `the ${sessions.only.name} group` : 'the sessions',
		subtitle: LIST_VIEWS.sessions.subtitle(data),
		summary: shown,
		speech: `${missing}${shown}${needsLine}.`,
		context: {
			pane: sessions?.only
				? `the sessions of the ${sessions.only.name} group`
				: sessions?.isShowingAll
					? 'every session, active ones by group, then the inactive ones'
					: LIST_VIEWS.sessions.pane,
			groups,
			total: rows.length,
			needYou: needs,
			hiddenInactive: sessions && !sessions.isShowingAll ? sessions.total - sessions.active : 0,
		},
	};
};

// In place: one group, every session, or back to the active ones. Kept off the chips: the card has
// its own quiet toggle.
const sessionsViewActions = (data: ListPaneData): (ActionSpec | false | null)[] => {
	const sessions = data.sessions;

	if (!sessions) {
		return [];
	}

	const hidden = sessions.total - sessions.active;

	return [
		...sessions.named
			.filter((group) => group.id !== sessions.only?.id)
			.map((group) =>
				action(
					`group:${group.id}`,
					`Show only the ${group.name} group`,
					sessionsList.with({ group: group.id }),
					{
						suggest: false,
						hint: `only when asked to show the ${group.name} group`,
					},
				),
			),
		!sessions.isShowingAll &&
			!sessions.only &&
			hidden > 0 &&
			// Its label keeps clear of the root's "Show all sessions": that is the active ones.
			action('all', 'Show the inactive sessions too', sessionsList.with({ all: true }), {
				suggest: false,
				hint: `only when the ${hidden} inactive ones are asked for`,
			}),
		(sessions.isShowingAll || sessions.only) &&
			action('active', 'Show only the active sessions', sessionsList, {
				suggest: false,
				hint: 'only when asked to show the active ones again, every group',
			}),
	];
};

export const sessionsList = defineCollection({
	name: TOOL.sessions,
	fields: sessionsFields,
	load: async ({ api, fields }) => toSessionsList(await loadOverview(api), fields),
	describe: ({ data }) => describeSessions(data),
	rows: listRows,
	actions: ({ data }) => [
		...rowActions(data),
		...sessionsViewActions(data),
		action('details', "Show a session's details", sessionDetails, {
			placement: 'beside',
			params: { ref: param.entity('The session') },
			suggest: false,
			hint: 'its name, its group and whether it is active: “details of store-front”',
		}),
		action('group_details', "Show a group's details", groupDetails, {
			placement: 'beside',
			params: { group: param.text('The group') },
			suggest: false,
			hint: "a click on a group's name",
		}),
		startAction(),
		action(
			'new_workstream',
			'Make a workstream',
			{ name: TOOL.newWorkstream },
			{
				placement: 'beside',
				suggest: false,
				hint: 'the form for one: “new workstream”',
			},
		),
		needsAction(),
		...openByRefActions(),
	],
	component: ListCard,
});

// What a group request takes when said: the group's name.
export const GROUP_PARAMS = { group: param.text("The group's name") };

export interface NeedsPaneData {
	rows: NeedRow[];
}

export const toNeedsList = (overview: Overview): NeedsPaneData => ({ rows: listNeeds(overview) });

// A row opens the session that answers it (a failing server's: its workstream's, where Dev servers
// has Fix), as the big card.
const openNeed = (row: NeedRow) => openRef(row.screen.ref);

// Beside whatever is open: what needs you, from anywhere.
export const needsAction = () =>
	action('needs', 'Open the Needs you card', needsYou, {
		placement: 'beside',
		hint: 'only when asked what needs me, or to open or show the Needs you card',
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
	matches: { ref: string; title: string; sub: string; tone: Tone; state: string }[];
}

const normal = (text: string): string =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9#]+/g, ' ')
		.trim();

// The session that sets crew up, by its name, or by "crew", which it was called before.
const SETUP_NAME = /^(?:the )?(?:(?:crew )?set ?up|crew)(?: session)?$/;

// "Set up", "set-up" and "setup" are one name.
const joined = (text: string): string => normal(text).replaceAll(' ', '');

const isCalled = (session: ApiSessionSummary, names: string[]): boolean =>
	[session.label, ...toLocalRef(session.ref).split('/')].some((each) =>
		names.includes(joined(each)),
	);

// Said as a whole name, it opens at once: what only holds the word (crew-docs, a task about crew)
// asks nothing. A session really called crew comes instead of Setup, one called setup beside it.
const findSetup = (sessions: ApiSessionSummary[], wanted: string): ApiSessionSummary[] => {
	if (!SETUP_NAME.test(wanted)) {
		return [];
	}

	const setup = sessions.filter((session) => session.kind === 'setup');
	const said = joined(wanted.replace(/^the /, '').replace(/ session$/, ''));
	const isCrewSaid = said === 'crew';
	const called = sessions
		.filter(isManaged)
		.filter((session) => isCalled(session, isCrewSaid ? [said] : [said, 'setup']));

	return isCrewSaid && called.length > 0 ? called : [...setup, ...called];
};

// Every session whose name or ref holds the words said, and every open task whose title does. A task's
// ref is only matched when its number is said ("#2"): the ref holds its workstream's name, so
// "open store-front" would otherwise find the workstream's tasks beside it and ask which.
export const findSessions = (overview: Overview, name: string): FindPaneData['matches'] => {
	const wanted = normal(name);
	const holds = (text: string) => normal(text).includes(wanted);
	const named = overview.sessions
		.filter(isManaged)
		.filter((session) => holds(session.label) || holds(session.ref));
	const setup = findSetup(overview.sessions, wanted);
	const sessions = (setup.length > 0 ? setup : named).map((session) => ({
		ref: session.ref,
		title: session.label,
		sub: machineTitle(overview.machines, session.machine),
		...lookOfSession({
			session,
			asks: overview.asks,
			denials: overview.denials.filter((denial) => denial.ref === session.ref).length,
			isOffline: isOffline(overview.machines, session.machine),
		}),
	}));
	const tasks = (setup.length > 0 ? [] : overview.tasks)
		.filter((task) => !task.isClosed)
		.filter((task) => holds(task.title) || (wanted.includes('#') && holds(task.ref)))
		.map((task) => ({
			ref: task.ref,
			title: task.title,
			sub: `task #${task.n}`,
			tone: toneOfTask(task),
			state: stateOfTask(task),
		}));

	return wanted ? [...sessions, ...tasks] : [];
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
