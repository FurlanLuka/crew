// What Home shows, pure: what waits on the developer, what finished, what is at work, and what can be
// done: an action of the card, which voice takes in the same words, or words left in Crew's box.
import type { ApiDevServer, ApiSessionSummary, ApiTask } from '../../api/schema.js';
import { machineOf } from '../../shared/machine-ref.js';
import { countOf, joinNames } from '../count.js';
import { opensHere, type PageAddress } from '../opens-here.js';
import { isOffline } from '../../api/needs.js';
import { clip, describeKind, lookOfSession, machineTitle, toneOfTask } from './look.js';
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
	// The ones crew has no word from now: what they hold is unknown.
	unheard: string[];
	// One of them may still say it holds something in a moment.
	isConnecting: boolean;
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

// waiting: what is listed under needs already, so nothing shows twice.
const listWorking = (
	{ sessions, tasks, asks, denials, machines }: Overview,
	waiting: Set<string>,
): HomeRow[] => {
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
			.filter((task) => !isOffline(machines, machineOf(task.ref)))
			.filter((task) => !waiting.has(task.ref) && !asks.some((each) => each.ref === task.ref))
			.map(taskRow),
	];
};

const listFinished = (tasks: ApiTask[], waiting: Set<string>): HomeRow[] =>
	tasks
		.filter((task) => !task.isClosed && !task.isHanded && !waiting.has(task.ref))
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
	const needs = listNeeds(overview);
	const waiting = new Set(needs.map((row) => row.screen.ref));

	return {
		needs,
		finished: listFinished(overview.tasks, waiting),
		working: listWorking(overview, waiting),
		example: pickExample(overview),
		workstreamCount: workstreams.length,
		machines: [null, ...overview.machines.map((machine) => machine.id)]
			.filter((id) => held.has(id))
			.map((id) => machineTitle(overview.machines, id)),
		unheard: overview.machines
			.filter((machine) => isOffline(overview.machines, machine.id))
			.map((machine) => machine.name),
		isConnecting: overview.machines.some(
			({ status }) => status === 'connecting' || status === 'syncing',
		),
	};
};

export const describeNeeds = (count: number): string =>
	count === 0 ? 'Nothing needs you' : `${countOf(count, 'thing needs', 'things need')} you`;

// The first project can be set up: nothing is known of, and no machine is about to say otherwise. One that
// stays out of reach holds nothing back.
export const hasNoProject = ({ workstreamCount, isConnecting }: HomeData): boolean =>
	workstreamCount === 0 && !isConnecting;

export const describeWhere = ({ workstreamCount, machines, unheard }: HomeData): string => {
	if (workstreamCount > 0) {
		return `${countOf(workstreamCount, 'workstream')} on ${joinNames(machines)}`;
	}

	return unheard.length > 0 ? `No word from ${joinNames(unheard)} yet` : 'No project yet';
};

// Its app, once a server of it answers at an address that opens from this page.
const pageServerOf = (example: HomeExample | null, page: PageAddress): ApiDevServer | null =>
	example?.servers.find(
		({ state, url }) =>
			state === 'running' &&
			url !== null &&
			opensHere({ url, isRemote: machineOf(example.ref) !== null, page }),
	) ?? null;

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

const START = 'Start work';
const SET_UP = 'Set things up';
const ADD_REPO = 'Add another repo';

const run = (actionId: string): HomeWay['press'] => ({ kind: 'run', actionId });

export const listHomeGroups = (
	{ example, workstreamCount, machines }: HomeData,
	address: PageAddress,
): HomeGroup[] => {
	const page = pageServerOf(example, address);
	const workstreams: HomeWay = {
		title: 'Your workstreams',
		says: 'show my workstreams',
		does: 'And whether their dev servers run',
		press: run(HOME_ACTION.workstreams),
	};

	const groups: HomeGroup[] = [
		{
			head: START,
			about: 'Each workstream has its own copy of your repos and its own Claude.',
			ways: [
				{
					title: 'Start a session',
					does: machines.length > 1 ? 'On any of your machines' : 'In a workstream or any folder',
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
			about: 'Each workstream runs its own dev servers, on its own ports.',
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
			head: SET_UP,
			about: 'Ask Setup in your own words. It asks before it removes anything.',
			ways: [
				{
					title: ADD_REPO,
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

	// With nothing set up, the first project leads: only what makes sense before it stays.
	return workstreamCount === 0
		? groups
				.filter(({ head }) => head === START || head === SET_UP)
				.map((group) => ({ ...group, ways: group.ways.filter((way) => way.title !== ADD_REPO) }))
		: groups;
};
