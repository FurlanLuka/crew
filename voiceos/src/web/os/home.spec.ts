import { describe, expect, it } from 'bun:test';
import {
	describeNeeds,
	describeWhere,
	hasNoProject,
	HOME_ACTION,
	type HomeData,
	listHomeGroups,
	toHomeData,
} from './home.js';
import { MACHINES, permission, summary, task } from './spec-fixtures.js';
import { homeActions } from './tools/home-tools.js';
import { ids, overview, WORKSTREAM } from './tools/tool-fixtures.js';

const HERE = { hostname: 'localhost', pathname: '/chat' };

const titlesOf = (data: HomeData, page = HERE): string[] =>
	listHomeGroups(data, page).flatMap((group) => group.ways.map((way) => way.title));

describe('toHomeData', () => {
	it('done tasks → finished, newest first and five at most; closed and handed over ones never', () => {
		const done = [1, 2, 3, 4, 5, 6].map((n) => task(n, { status: 'done' }));
		const data = toHomeData(
			overview({
				tasks: [
					...done,
					task(7, { status: 'done', isClosed: true }),
					task(8, { status: 'done', isHanded: true }),
				],
			}),
		);

		expect(data.finished.map((row) => row.title)).toEqual([
			'Task 6',
			'Task 5',
			'Task 4',
			'Task 3',
			'Task 2',
		]);
	});

	it('at work → sessions, Setup and running tasks; one that waits on an answer is only in needs', () => {
		const data = toHomeData(
			overview({
				sessions: [
					summary('setup', { kind: 'setup', label: 'Setup', status: 'running' }),
					summary('store-front/main', { label: 'store-front', status: 'running' }),
					summary('signals/main', { label: 'signals' }),
					summary('store-front/main#3', { status: 'running' }),
				],
				asks: [permission, { ...permission, id: 'a2', ref: 'store-front/main#4' }],
				tasks: [3, 4].map((n) => task(n, { status: 'working', isRunning: true })),
			}),
		);

		expect(data.working.map((row) => row.id)).toEqual(['setup', 'store-front/main#3']);
		expect(data.needs.map((row) => row.screen.ref)).toContain('store-front/main#4');
	});

	it('a task whose reply ended by asking, its Claude idle → in needs alone, done or not', () => {
		const asked = { needsUser: { text: 'Should I push it?', at: 1 } };
		const data = toHomeData(
			overview({
				sessions: [3, 4].map((n) => summary(`store-front/main#${n}`, asked)),
				tasks: [
					task(3, { status: 'done', isRunning: true }),
					task(4, { status: 'done', isRunning: false }),
				],
			}),
		);

		expect(data.needs.map((row) => row.screen.ref)).toEqual(
			expect.arrayContaining(['store-front/main#3', 'store-front/main#4']),
		);
		expect(data.working).toEqual([]);
		expect(data.finished).toEqual([]);
	});

	it('a running task on a machine out of reach, or with a blocked call → not at work', () => {
		const running = { status: 'working', isRunning: true } as const;
		const data = toHomeData(
			overview({
				tasks: [
					task(3, running),
					task(4, running),
					task(5, { ...running, ref: 'vm1:signals/main#5' }),
				],
				denials: [
					{
						id: 'd1',
						ref: 'store-front/main#4',
						at: 1,
						toolName: 'Bash',
						summary: 'git push',
					},
				],
			}),
		);

		expect(data.working.map((row) => row.id)).toEqual(['store-front/main#3']);
	});

	it('the example → the first in the developer’s order that has repos and is in reach', () => {
		const row = (ref: string, overrides = {}) => ({
			...WORKSTREAM,
			ref,
			label: ref,
			servers: [],
			...overrides,
		});
		const data = toHomeData(
			overview({
				workstreams: [
					row('admin/main'),
					row('chat/notes', { isChat: true }),
					row('infra-ops/main', { isRepoless: true }),
					row('vm1:signals/main', { machine: 'vm1' }),
					row('store-api/main'),
				],
				active: ['chat/notes', 'infra-ops/main', 'vm1:signals/main', 'store-api/main'],
			}),
		);

		expect(data.example?.ref).toBe('store-api/main');
		expect(describeWhere(data)).toBe('4 workstreams on This Mac and studio-mini');
	});

	it.each([
		['connecting', false],
		['unreachable', true],
	] as const)(
		'nothing here, a machine %s → says so; the first project offered: %p',
		(status, isOffered) => {
			const machines = MACHINES.map((machine) => ({ ...machine, status }));
			const data = toHomeData(overview({ workstreams: [], tasks: [], machines }));

			expect(hasNoProject(data)).toBe(isOffered);
			expect(describeWhere(data)).toStartWith('No word from ');
		},
	);

	it('nothing set up → no example, and says so', () => {
		const data = toHomeData(overview({ workstreams: [], tasks: [], machines: [] }));

		expect(data.example).toBeNull();
		expect(describeWhere(data)).toBe('No project yet');
	});
});

describe('listHomeGroups', () => {
	it('an app that answers → its page; none does → the workstreams instead', () => {
		const withPage = toHomeData(overview());
		const down = toHomeData(overview({ workstreams: [{ ...WORKSTREAM, servers: [] }] }));

		expect(titlesOf(withPage)).toEqual([
			'Start a session',
			'New task in store-front',
			'What needs you',
			'Open store-front',
			'Dev servers',
			'Open the page',
			'Add another repo',
			'Connect another machine',
		]);
		expect(titlesOf(down)).toContain('Your workstreams');
		expect(titlesOf(down)).not.toContain('Open the page');
	});

	it('no workstream → nothing that names one', () =>
		expect(titlesOf(toHomeData(overview({ workstreams: [], tasks: [] })))).toEqual([
			'Start a session',
			'Connect another machine',
		]));

	it('a localhost app on a phone, or on another machine → the workstreams, never a page that cannot open', () => {
		const here = toHomeData(overview());
		const remote = toHomeData(
			overview({
				workstreams: [{ ...WORKSTREAM, ref: `vm1:${WORKSTREAM.ref}`, machine: 'vm1' }],
			}),
		);

		expect(titlesOf(here, { hostname: 'localhost', pathname: '/phone/k1' })).toContain(
			'Your workstreams',
		);
		expect(titlesOf(remote)).toContain('Your workstreams');
	});

	it.each([
		['an app up', overview()],
		['no server', overview({ workstreams: [{ ...WORKSTREAM, servers: [] }] })],
		['no workstream', overview({ workstreams: [] })],
	])('%s → every row presses an action the card has', (_, from) => {
		const data = toHomeData(from);
		const offered = ids(homeActions(data));
		const pressed = listHomeGroups(data, HERE).flatMap((group) =>
			group.ways.flatMap(({ press }) => (press.kind === 'run' ? [press.actionId] : [])),
		);

		expect([...pressed, HOME_ACTION.say].filter((id) => !offered.includes(id))).toEqual([]);
	});
});

describe('what its rows say', () => {
	const data = toHomeData(overview());
	const said = listHomeGroups(data, HERE).flatMap(({ ways }) =>
		ways.flatMap(({ says, press }) => (says && press.kind === 'run' ? [{ says, press }] : [])),
	);

	it('one or more is worded, and each names an action the card has', () => {
		const offered = ids(homeActions(data));

		expect(said.length).toBeGreaterThan(3);
		expect(said.filter(({ press }) => !offered.includes(press.actionId))).toEqual([]);
	});
});

describe('describeNeeds', () => {
	it.each([
		[0, 'Nothing needs you'],
		[1, '1 thing needs you'],
		[3, '3 things need you'],
	])('%i → %s', (count, words) => expect(describeNeeds(count)).toBe(words));
});
