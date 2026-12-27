// What crew itself holds, as cards: the Workstreams and Repos pages, one of either beside, and the two
// forms that add one. The cards read crew on their own (/api/crew), so a pane's data is names alone: a
// value set on a workstream reaches no session, no voice and no log.
import { z } from 'zod';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import { SETUP_REF, toLocalRef } from '../../../shared/machine-ref.js';
import { CREW_LABEL } from '../../../shared/machines.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { countOf } from '../../count.js';
import { AddRepoCard } from '../crew/AddRepoCard.js';
import { OPEN_CREW } from '../crew/ask-crew.js';
import { NewWorkstreamCard } from '../crew/NewWorkstreamCard.js';
import { RepoCard } from '../crew/RepoCard.js';
import { ReposCard } from '../crew/ReposCard.js';
import { SetupChecksCard } from '../crew/SetupChecksCard.js';
import { WorkstreamCard } from '../crew/WorkstreamCard.js';
import { WorkstreamsCard } from '../crew/WorkstreamsCard.js';

import { action, type MaybeAction, param, root } from '../workspace/define-tool.js';
import { defineTool } from './kit.js';
import { needsAction } from './list-tools.js';
import { activateAndOpen } from './manage-mutations.js';
import { sendWords } from './mutations.js';
import { openByRefActions, openRef } from './session-tools.js';

export interface CrewPageData {
	// null: no machine has answered yet, which is not the same as holding none.
	rows: { id: string; name: string; isFailed: boolean }[] | null;
}

export interface WorkstreamPaneData {
	name: string;
}

export interface RepoPaneData {
	name: string;
}

export const crewAction = (): ActionSpec =>
	action(OPEN_CREW, `Open ${CREW_LABEL}`, openRef(SETUP_REF), {
		placement: 'new',
		suggest: false,
		hint: 'the session that sets things up: “open Setup”, “talk to Setup”',
	});

// --- One workstream ---

export const workstreamView = defineTool({
	name: TOOL.workstream,
	fields: z.object({ ref: z.string().min(1) }),
	...SIDE,
	load: async ({ fields }): Promise<WorkstreamPaneData> => ({ name: toLocalRef(fields.ref) }),
	describe: ({ data }) => ({
		title: data.name,
		spokenTitle: `the ${data.name} workstream`,
		subtitle: 'Its dev servers, its values and its session',
		context: { pane: "a workstream's setup: its dev servers and values", workstream: data.name },
	}),
	actions: ({ data, fields: { ref } }) => [
		action('session', 'Open its session', openRef(ref), {
			placement: 'new',
			hint: '“open its session”, “go to it”',
		}),
		action('activate', 'Start its session', activateAndOpen.with({ ref, label: data.name }), {
			suggest: false,
			hint: 'only when asked to start or activate its session',
		}),
		crewAction(),
	],
	component: WorkstreamCard,
});

export const addRepo = defineTool({
	name: TOOL.addRepo,
	// The machine it starts on, when the card before it was about one.
	fields: z.object({ machine: z.string().optional() }),
	...SIDE,
	load: async () => ({}),
	describe: () => ({
		title: 'Add a repo',
		spokenTitle: 'the form for a repo',
		subtitle: 'From a Git link, or a folder you already have',
		context: { pane: 'a form that adds a repo', note: 'filled in by typing' },
	}),
	actions: () => [
		action(
			'added',
			'Show the repo just added',
			{ name: TOOL.repo },
			{
				params: { repo: param.text('The repo') },
				suggest: false,
				hint: 'a click on the form',
			},
		),
		crewAction(),
	],
	component: AddRepoCard,
});

export const newWorkstream = defineTool({
	name: TOOL.newWorkstream,
	...SIDE,
	load: async () => ({}),
	describe: () => ({
		title: 'New workstream',
		spokenTitle: 'the form for a workstream',
		subtitle: 'Its own copy of the repos, with its own ports',
		context: { pane: 'a form that makes a workstream', note: 'filled in by typing' },
	}),
	actions: () => [
		action('made', 'Show the workstream just made', workstreamView, {
			params: { ref: param.text('The workstream') },
			suggest: false,
			hint: 'a click on the form',
		}),
		action('add_repo', 'Add a repo first', addRepo, {
			params: { machine: param.text('The machine, by its id') },
			suggest: false,
			hint: 'a click on the form',
		}),
		crewAction(),
	],
	component: NewWorkstreamCard,
});

// --- One repo ---

export const repoView = defineTool({
	name: TOOL.repo,
	// Its name, with its machine: vm1:signals.
	fields: z.object({ repo: z.string().min(1) }),
	...SIDE,
	load: async ({ fields }): Promise<RepoPaneData> => ({ name: toLocalRef(fields.repo) }),
	describe: ({ data }) => ({
		title: data.name,
		spokenTitle: `the ${data.name} repo`,
		subtitle: 'How crew installs and runs it',
		context: { pane: 'what crew recorded about a repo', repo: data.name },
	}),
	actions: () => [crewAction()],
	component: RepoCard,
});

// --- What Crew sets up now ---

export const setupChecks = defineTool({
	name: TOOL.setupChecks,
	...SIDE,
	load: async () => ({}),
	describe: () => ({
		title: 'Checks',
		spokenTitle: 'the checks',
		subtitle: 'What is being set up',
		context: { pane: 'the checks of what is being set up' },
	}),
	actions: () => [crewAction()],
	component: SetupChecksCard,
});

// --- The pages ---

const describePage = (data: CrewPageData, title: string, one: string) => {
	const rows = data.rows ?? [];
	const failed = rows.filter((row) => row.isFailed);

	return {
		title,
		spokenTitle: `the ${title.toLowerCase()}`,
		summary: data.rows ? countOf(rows.length, one) : '',
		context: {
			pane: `every ${one} crew has`,
			total: data.rows ? rows.length : 'not read yet',
			failing: failed.map((row) => row.name),
		},
		entities: rows.map((row) => ({ id: row.id, label: row.name })),
	};
};

const pageActions = (): MaybeAction[] => [
	action(
		'settings',
		'Back to the settings',
		{ name: TOOL.settings },
		{
			suggest: false,
			hint: '“back to settings”',
		},
	),
	crewAction(),
	needsAction(),
	...openByRefActions(),
];

export const workstreamsPage = defineTool({
	name: TOOL.workstreams,
	load: async (): Promise<CrewPageData> => ({ rows: null }),
	describe: ({ data }) => describePage(data, 'Workstreams', 'workstream'),
	actions: () => [
		action('open', "Show a workstream's setup", workstreamView, {
			placement: 'beside',
			params: { ref: param.entity('The workstream') },
			suggest: false,
			hint: 'one on this page: “show store main”, “what is wrong with signals”',
		}),
		action('new', 'Make a workstream', newWorkstream, {
			placement: 'beside',
			hint: 'the form: “new workstream”',
		}),
		...pageActions(),
	],
	component: WorkstreamsCard,
});

export const reposPage = defineTool({
	name: TOOL.repos,
	load: async (): Promise<CrewPageData> => ({ rows: null }),
	describe: ({ data }) => describePage(data, 'Repos', 'repo'),
	actions: () => [
		action('open', "Show a repo's setup", repoView, {
			placement: 'beside',
			params: { repo: param.entity('The repo') },
			suggest: false,
			hint: 'one on this page: “show signals”, “how does store api install”',
		}),
		action('new', 'Add a repo', addRepo, {
			placement: 'beside',
			hint: 'the form: “add a repo”',
		}),
		...pageActions(),
	],
	component: ReposCard,
});

export const CREW_TOOLS = [
	workstreamsPage,
	reposPage,
	workstreamView,
	newWorkstream,
	repoView,
	addRepo,
	setupChecks,
];

export const CREW_ROOTS = {
	crew: 'crew',
	askCrew: 'ask_crew',
	workstreams: 'workstreams',
	repos: 'repos',
} as const;

// Its name in either spelling, or the one it had before; never “the crew session”, which can be a
// workstream's.
const ASK_SETUP = ['ask', 'tell'].flatMap((verb) =>
	['setup', 'set up', 'crew', 'the setup session', 'the set up session'].map(
		(name) => `${verb} ${name}`,
	),
);

export const crewRoots = (): ActionSpec[] => [
	// "Open crew" alone is a name: a workstream can be called crew, and the search knows (findSessions).
	root(CREW_ROOTS.crew, `Open ${CREW_LABEL}`, openRef(SETUP_REF), {
		hint: 'the session that sets crew up, when “setup” is said: “open Setup”, “go to the setup session”; “open crew” alone opens by name',
	}),
	// From any card, without leaving it: only when Crew is named, so words for the session on screen
	// never go there.
	root(
		CREW_ROOTS.askCrew,
		'Ask Setup for something',
		sendWords.with({ ref: SETUP_REF, label: CREW_LABEL }),
		{
			params: {
				text: param.text('What Setup should do', {
					verbatim: true,
					question: 'What should Setup do?',
				}),
			},
			said: ASK_SETUP,
			// “Tell the setup script to …” is for the session on screen.
			isSaidWhole: true,
			suggest: false,
			hint: 'only when Setup is told or asked something: “ask Setup to add the signals repo”, “tell Setup to start store-front”',
		},
	),
	root(CREW_ROOTS.workstreams, 'Open the workstreams', workstreamsPage, {
		hint: 'every workstream and whether its dev servers run: “show my workstreams”',
	}),
	root(CREW_ROOTS.repos, 'Open the repos', reposPage, {
		hint: 'every repo crew knows: “show my repos”',
	}),
];
