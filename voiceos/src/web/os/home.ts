// What Home shows, pure: what waits on the developer, what finished, what is at work, and what can be
// done, each as something to press that voice takes in the same words.
import type { ApiDevServer, ApiSessionSummary, ApiTask } from '../../api/schema.js';
import { countOf, joinNames } from '../count.js';
import {
	clip,
	describeKind,
	isOffline,
	isTaskNeedingYou,
	lookOfSession,
	machineTitle,
	toneOfTask,
} from './look.js';
import { listNeeds, type NeedRow } from './needs.js';
import type { Overview } from './os-context.js';

export interface HomeRow {
	// The session it opens.
	id: string;
	title: string;
	sub: string;
}

// The workstream the examples name, so each one is about something the developer has.
export interface HomeExample {
	ref: string;
	label: string;
	servers: ApiDevServer[];
}

export interface HomeData {
	needs: NeedRow[];
	finished: HomeRow[];
	working: HomeRow[];
	example: HomeExample | null;
	workstreamCount: number;
	// Where they are: This Mac, then the others that hold one.
	machines: string[];
}

const MAX_FINISHED = 5;

const taskRow = (task: ApiTask): HomeRow => ({
	id: task.ref,
	title: task.title,
	sub: [`${task.workstream}#${task.n}`, task.summary ? clip(task.summary, 70) : '']
		.filter(Boolean)
		.join(' · '),
});

const updatedAt = (task: ApiTask): number => Date.parse(task.updated) || 0;

const listWorking = ({ sessions, tasks, asks, denials, machines }: Overview): HomeRow[] => {
	const isWorking = (session: ApiSessionSummary): boolean =>
		session.kind !== 'task' &&
		lookOfSession({
			session,
			asks,
			denials: denials.filter((denial) => denial.ref === session.ref).length,
			isOffline: isOffline(machines, session.machine),
		}).tone === 'running';

	return [
		...sessions.filter(isWorking).map((session) => ({
			id: session.ref,
			title: session.label,
			sub: [
				describeKind(session.kind),
				session.machine === null ? '' : machineTitle(machines, session.machine),
			]
				.filter(Boolean)
				.join(' · '),
		})),
		...tasks
			.filter((task) => !task.isClosed && toneOfTask(task) === 'running')
			.filter((task) => !asks.some((ask) => ask.ref === task.ref))
			.map(taskRow),
	];
};

const listFinished = (tasks: ApiTask[]): HomeRow[] =>
	tasks
		.filter((task) => !task.isClosed && !task.isHanded && !isTaskNeedingYou(task))
		.filter((task) => toneOfTask(task) === 'good')
		.sort((a, b) => updatedAt(b) - updatedAt(a))
		.slice(0, MAX_FINISHED)
		.map(taskRow);

// The first in the developer's own order, an active one before any other: it holds still while they
// read, where the latest one touched would change under a click.
const pickExample = ({ workstreams, active, machines }: Overview): HomeExample | null => {
	const order = (ref: string): number => {
		const at = active.indexOf(ref);

		return at === -1 ? active.length : at;
	};

	const [first] = workstreams
		.filter((each) => !each.isChat && !each.isRepoless && !isOffline(machines, each.machine))
		.sort((a, b) => order(a.ref) - order(b.ref));

	return first ? { ref: first.ref, label: first.label, servers: first.servers } : null;
};

export const toHomeData = (overview: Overview): HomeData => {
	const workstreams = overview.workstreams.filter((each) => !each.isChat);
	const held = new Set(workstreams.map((each) => each.machine));

	return {
		needs: listNeeds(overview),
		finished: listFinished(overview.tasks),
		working: listWorking(overview),
		example: pickExample(overview),
		workstreamCount: workstreams.length,
		machines: [null, ...overview.machines.map((machine) => machine.id)]
			.filter((id) => held.has(id))
			.map((id) => machineTitle(overview.machines, id)),
	};
};

export const describeNeeds = (count: number): string =>
	count === 0 ? 'Nothing needs you' : `${countOf(count, 'thing needs', 'things need')} you`;

export const describeWhere = ({ workstreamCount, machines }: HomeData): string =>
	workstreamCount === 0
		? 'No project yet'
		: `${countOf(workstreamCount, 'workstream')} on ${joinNames(machines)}`;

// Its app, once a server of it answers.
export const pageServerOf = (example: HomeExample | null): ApiDevServer | null =>
	example?.servers.find((server) => server.state === 'running' && server.url !== null) ?? null;

// The card's own actions, as its rows press them (tools/home-tools.tsx).
export const HOME_ACTION = {
	start: 'start',
	tasks: 'tasks',
	needs: 'needs',
	example: 'example',
	servers: 'servers',
	workstreams: 'workstreams',
	say: 'say',
} as const;

export interface HomeWay {
	// As its button reads.
	title: string;
	// What asks for it aloud, shown instead when the page can be talked to.
	says?: string;
	does: string;
	// An action of the card, or words left in Crew's box to finish.
	press: { kind: 'run'; actionId: string } | { kind: 'ask'; words: string };
}

export interface HomeGroup {
	head: string;
	about: string;
	ways: HomeWay[];
}

const run = (actionId: string): HomeWay['press'] => ({ kind: 'run', actionId });

export const listHomeGroups = ({ example }: HomeData): HomeGroup[] => {
	const page = pageServerOf(example);
	const workstreams: HomeWay = {
		title: 'Your workstreams',
		says: 'show my workstreams',
		does: 'And whether their dev servers run',
		press: run(HOME_ACTION.workstreams),
	};

	return [
		{
			head: 'Start work',
			about: 'Each workstream has its own copy of your repos and its own Claude.',
			ways: [
				{
					title: 'Start a session',
					does: 'On any of your machines',
					press: run(HOME_ACTION.start),
				},
				...(example
					? [
							{
								title: `New task in ${example.label}`,
								says: `new task in ${example.label}`,
								does: 'Another Claude does it beside the session',
								press: run(HOME_ACTION.tasks),
							},
						]
					: []),
			],
		},
		{
			head: 'Follow it',
			about: 'Sessions work by themselves and turn blue when they need you.',
			ways: [
				{
					title: 'What needs you',
					says: 'what needs me',
					does: 'Opens what waits on you',
					press: run(HOME_ACTION.needs),
				},
				...(example
					? [
							{
								title: `Open ${example.label}`,
								says: `open ${example.label}`,
								does: 'Shows its conversation',
								press: run(HOME_ACTION.example),
							},
						]
					: []),
			],
		},
		{
			head: 'Run your apps',
			about: 'crew starts the dev servers of each workstream and watches them.',
			ways: [
				...(example
					? [
							{
								title: 'Dev servers',
								says: 'dev servers',
								does: `The ones of ${example.label}: start, stop, logs`,
								press: run(HOME_ACTION.servers),
							},
						]
					: []),
				page && example
					? {
							title: 'Open the page',
							says: 'open the page',
							does: `${example.label} ${page.name}, in a new tab`,
							press: run(`open_page:${page.name}`),
						}
					: workstreams,
			],
		},
		{
			head: 'Set things up',
			about: 'Ask Crew in your own words. It asks before it removes anything.',
			ways: [
				{
					title: 'Add another repo',
					does: 'Finds how it installs and runs',
					press: { kind: 'ask', words: 'Add another repo: ' },
				},
				{
					title: 'Connect another machine',
					does: 'Its sessions show up here too',
					press: { kind: 'ask', words: 'Connect another machine' },
				},
			],
		},
	];
};
