// Home: what can be done, with what needs you beside it. Its rows are actions, said in
// the same words, but for those that leave words in Crew's box.
import { TOOL } from '../../../shared/os-tools.js';
import {
	describeNeeds,
	describeWhere,
	HOME_ACTION,
	type HomeData,
	type HomeRow,
	toHomeData,
} from '../home.js';
import { HomeCard } from '../HomeCard.js';
import { action, type MaybeAction } from '../workspace/define-tool.js';
import { crewAction, workstreamsPage } from './crew-tools.js';
import { defineCollection } from './kit.js';
import { needsAction } from './list-tools.js';
import { startAction } from './manage-tools.js';
import { loadOverview } from './overview.js';
import { openByRefActions, openRef } from './session-tools.js';
import { settingsSection } from './settings-tools.js';
import { devServers, openPageActions, workstreamTasks } from './side-tools.js';

interface ListedRow extends HomeRow {
	ref: string;
}

// A need by its own id: a session can wait on more than one.
const listRows = (data: HomeData): ListedRow[] => [
	...data.needs.map(({ id, title, sub, screen }) => ({ id, title, sub, ref: screen.ref })),
	...[...data.finished, ...data.working].map((row) => ({ ...row, ref: row.id })),
];

const exampleActions = ({ example }: HomeData): MaybeAction[] =>
	example
		? [
				// Its name stays out of the labels: “open store-front” is a search by name, from anywhere.
				action(HOME_ACTION.example, 'Open the workstream on the card', openRef(example.ref), {
					placement: 'new',
					suggest: false,
					hint: 'a click on the card',
				}),
				action(
					HOME_ACTION.tasks,
					'Show the tasks',
					workstreamTasks.with({ workstream: example.ref }),
					{
						placement: 'beside',
						suggest: false,
						hint: `the tasks of ${example.label}, where one is added: a click on the card`,
					},
				),
				action(
					HOME_ACTION.servers,
					'Show the dev servers',
					devServers.with({ workstream: example.ref }),
					{
						placement: 'beside',
						hint: `the dev servers of ${example.label}: “dev servers”, “open the dev servers”`,
					},
				),
				...openPageActions(example.ref, example.servers),
			]
		: [];

export const homeActions = (data: HomeData): MaybeAction[] => [
	startAction(),
	needsAction(),
	...exampleActions(data),
	action(HOME_ACTION.workstreams, 'Open the workstreams', workstreamsPage, {
		placement: 'new',
		suggest: false,
		hint: 'every workstream and whether its dev servers run',
	}),
	action(HOME_ACTION.say, 'Show what can be said', settingsSection.with({ section: 'say' }), {
		placement: 'beside',
		suggest: false,
		hint: 'every example: “what can I say”',
	}),
	crewAction(),
	...openByRefActions(),
];

export const home = defineCollection({
	name: TOOL.home,
	load: async ({ api }) => toHomeData(await loadOverview(api)),
	describe: ({ data }) => ({
		title: 'Home',
		spokenTitle: 'home',
		subtitle: describeWhere(data),
		summary: describeNeeds(data.needs.length),
		speech: `${describeNeeds(data.needs.length)}.`,
		context: {
			pane: 'the home screen: what can be done, and what needs the developer',
			needYou: data.needs.length,
			working: data.working.length,
			finished: data.finished.length,
			...(data.example ? { workstreamOnTheCard: data.example.label } : {}),
		},
	}),
	rows: {
		items: listRows,
		id: (row) => row.id,
		label: (row) => row.title,
		line: (row) => `${row.title} (${row.sub})`,
		open: (row) => openRef(row.ref),
		placement: 'new',
	},
	actions: ({ data }) => homeActions(data),
	component: HomeCard,
});
