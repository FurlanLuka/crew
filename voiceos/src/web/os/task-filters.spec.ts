import { describe, expect, it } from 'bun:test';
import type { ApiWorkstream } from '../../api/schema.js';
import {
	describeCloseQuestion,
	describeFilter,
	findWorkstream,
	matchTasks,
	numberSaid,
	parseOlderThan,
	type TaskFilter,
	spokenNumber,
	toTaskTitle,
} from './task-filters.js';
import { task } from './spec-fixtures.js';

// Wednesday 9 December 2026, 15:00 local.
const NOW = new Date(2026, 11, 9, 15, 0, 0).getTime();
const local = (day: number, hour = 0) => new Date(2026, 11, day, hour).getTime();

describe('parseOlderThan', () => {
	it.each([
		['yesterday', local(8)],
		['older than yesterday', local(8)],
		['today', local(9)],
		['a week', NOW - 7 * 86_400_000],
		['one week', NOW - 7 * 86_400_000],
		['last week', NOW - 7 * 86_400_000],
		['3 days', NOW - 3 * 86_400_000],
		['two hours ago', NOW - 2 * 3_600_000],
		['a month old', NOW - 30 * 86_400_000],
		['2026-12-01', local(1)],
		['December 1', local(1)],
		['1 Dec', local(1)],
		['dec 1, 2025', new Date(2025, 11, 1).getTime()],
	])('%s', (said, want) => expect(parseOlderThan(said, NOW)).toBe(want));

	it.each(['soon', 'a while', 'banana days', ''])('%p reads as no age', (said) =>
		expect(parseOlderThan(said, NOW)).toBeNull(),
	);
});

const FRONT = 'store-front/main';
const API = 'store-api/main';
const at = (day: number) => new Date(local(day, 9)).toISOString();

const TASKS = [
	task(1, { title: 'Checkout retry', status: 'working', isRunning: true, created: at(1) }),
	task(2, { title: 'Cart totals', status: 'done', isHanded: true, created: at(2) }),
	task(3, { title: 'Coupon copy', status: 'needs_you', isHanded: true, created: at(9) }),
	task(4, { title: 'Price cache', status: 'needs_you', created: at(8) }),
	task(5, { title: 'Order export', status: 'done', created: at(3) }),
	task(6, { title: 'Late events', created: at(9) }),
	task(7, { title: 'Old closed', status: 'done', isClosed: true, created: at(1) }),
	task(1, { ref: `${API}#1`, workstream: API, title: 'Payment attempts', created: at(1) }),
];

const numbers = (filter: TaskFilter) =>
	matchTasks(TASKS, filter).map((each) => `${each.workstream}#${each.n}`);

describe('matchTasks', () => {
	it.each<[string, TaskFilter, string[]]>([
		[
			'all open, every workstream: never a closed one',
			{},
			[
				`${API}#1`,
				`${FRONT}#1`,
				`${FRONT}#2`,
				`${FRONT}#3`,
				`${FRONT}#4`,
				`${FRONT}#5`,
				`${FRONT}#6`,
			],
		],
		['handed over, whatever its status', { status: 'handed over' }, [`${FRONT}#2`, `${FRONT}#3`]],
		['done: not the handed ones', { status: 'done' }, [`${FRONT}#5`]],
		['needs you: not the handed ones', { status: 'needs you' }, [`${FRONT}#4`]],
		['working', { status: 'working' }, [`${FRONT}#1`]],
		['not started, one workstream', { status: 'not started', workstream: FRONT }, [`${FRONT}#6`]],
		[
			'older than yesterday: made before yesterday began',
			{ olderThan: local(8), workstream: FRONT },
			[`${FRONT}#1`, `${FRONT}#2`, `${FRONT}#5`],
		],
		['status and age together', { status: 'done', olderThan: local(8) }, [`${FRONT}#5`]],
		['a number', { task: '4', workstream: FRONT }, [`${FRONT}#4`]],
		['"#4" and "task 4"', { task: 'task #4', workstream: FRONT }, [`${FRONT}#4`]],
		['words of its title', { task: 'the checkout retry task' }, [`${FRONT}#1`]],
		['a number that is closed', { task: '7' }, []],
		['words matching nothing', { task: 'banana' }, []],
	])('%s', (_name, filter, want) => expect(numbers(filter)).toEqual(want));
});

describe('describeCloseQuestion', () => {
	it('one task: its number, title and what happens to its copy', () =>
		expect(describeCloseQuestion([TASKS[3]!])).toBe(
			'Close task #4 Price cache? Its copy goes to the trash; its branch is kept if unmerged.',
		));

	it('several in one workstream: the count and their numbers', () =>
		expect(describeCloseQuestion(TASKS.slice(1, 3))).toBe(
			'Close 2 tasks (#2, #3)? Their copies go to the trash; their branches are kept if unmerged.',
		));

	it('across workstreams: each number with its workstream', () =>
		expect(describeCloseQuestion([TASKS[0]!, TASKS[7]!])).toBe(
			'Close 2 tasks (store-front/main#1, store-api/main#1)? Their copies go to the trash; their branches are kept if unmerged.',
		));

	it('a long list: the first eight and how many more', () => {
		const many = Array.from({ length: 11 }, (_, index) => task(index + 1));

		expect(describeCloseQuestion(many)).toStartWith(
			'Close 11 tasks (#1, #2, #3, #4, #5, #6, #7, #8 and 3 more)?',
		);
	});
});

describe('describeFilter', () => {
	it.each<[TaskFilter, string | undefined, string]>([
		[{}, undefined, 'open tasks'],
		[{ status: 'handed over' }, undefined, 'handed-over tasks'],
		[{ status: 'done' }, 'yesterday', 'done tasks older than yesterday'],
		[{ task: 'checkout' }, undefined, 'open tasks matching “checkout”'],
	])('%p', (filter, age, want) => expect(describeFilter(filter, age)).toBe(want));
});

const workstream = (ref: string, label = ref): ApiWorkstream => ({
	ref,
	machine: null,
	label,
	name: null,
	branch: 'main',
	isChat: false,
	isRepoless: false,
	root: null,
	status: 'idle',
	isActive: true,
	openTasks: 0,
	servers: [],
});

describe('toTaskTitle', () => {
	it.each([
		['Fix the cart totals.', 'Fix the cart totals'],
		['  fix it  ', 'fix it'],
		['wait for it...', 'wait for it...'],
		['why does it fail?', 'why does it fail?'],
	])('%p → %p', (said, want) => expect(toTaskTitle(said)).toBe(want));
});

describe('findWorkstream', () => {
	const ALL = [
		workstream(FRONT),
		workstream(API),
		workstream('store-front-admin/main'),
		workstream('vm1:signals/wrk1', 'signals/wrk1'),
	];

	it.each([
		['store-front', FRONT],
		['store front main', FRONT],
		['store-api/main', API],
		['signals', 'vm1:signals/wrk1'],
	])('%s → %s', (said, ref) =>
		expect(findWorkstream(ALL, said)).toEqual({
			kind: 'one',
			workstream: ALL.find((each) => each.ref === ref)!,
		}),
	);

	it('nothing, and more than one', () => {
		expect(findWorkstream(ALL, 'billing').kind).toBe('none');
		expect(findWorkstream(ALL, 'store').kind).toBe('many');
	});
});

describe('numberSaid', () => {
	it.each([
		['4', 4],
		['#4', 4],
		['task 12', 12],
	])('%s', (said, want) => expect(numberSaid(said)).toBe(want));

	it.each(['checkout retry', 'retry 4 times', '', undefined])('%p names no number', (said) =>
		expect(numberSaid(said)).toBeNull(),
	);
});

describe('spokenNumber', () => {
	it.each([
		[4, 'four'],
		[13, 'thirteen'],
		[20, 'twenty'],
		[21, 'twenty one'],
		[99, 'ninety nine'],
		[100, '100'],
	])('%s → %s', (n, words) => expect(spokenNumber(n)).toBe(words));
});
