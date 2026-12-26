import { describe, expect, it } from 'bun:test';
import {
	describeNeeds,
	describeWhere,
	HOME_ACTION,
	type HomeData,
	listHomeGroups,
	toHomeData,
} from './home.js';
import { permission, summary, task } from './spec-fixtures.js';
import { homeActions } from './tools/home-tools.js';
import { ids, overview, WORKSTREAM } from './tools/tool-fixtures.js';

const titlesOf = (data: HomeData): string[] =>
	listHomeGroups(data).flatMap((group) => group.ways.map((way) => way.title));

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

	it('at work → sessions, Crew and running tasks; one that waits on an answer is only in needs', () => {
		const data = toHomeData(
			overview({
				sessions: [
					summary('setup', { kind: 'setup', label: 'Crew', status: 'running' }),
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

	it('nothing set up → no example, and says so', () => {
		const data = toHomeData(overview({ workstreams: [], tasks: [] }));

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
			'What needs you',
			'Your workstreams',
			'Add another repo',
			'Connect another machine',
		]));

	it.each([
		['an app up', overview()],
		['no server', overview({ workstreams: [{ ...WORKSTREAM, servers: [] }] })],
		['no workstream', overview({ workstreams: [] })],
	])('%s → every row presses an action the card has', (_, from) => {
		const data = toHomeData(from);
		const offered = ids(homeActions(data));
		const pressed = listHomeGroups(data).flatMap((group) =>
			group.ways.flatMap(({ press }) => (press.kind === 'run' ? [press.actionId] : [])),
		);

		expect([...pressed, HOME_ACTION.say].filter((id) => !offered.includes(id))).toEqual([]);
	});
});

describe('describeNeeds', () => {
	it.each([
		[0, 'Nothing needs you'],
		[1, '1 thing needs you'],
		[3, '3 things need you'],
	])('%i → %s', (count, words) => expect(describeNeeds(count)).toBe(words));
});
