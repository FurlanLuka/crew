import { describe, expect, it } from 'bun:test';
import { action } from '../test-support.js';
import { askedFor, isAskedFor, ownTextOf, unansweredOf } from './asked-for.js';
import type { Candidate } from './candidates.js';

const newTask = action({
	id: 'new_task',
	label: 'Add a task',
	tool: 'create-task',
	said: ['new task', 'add a task', 'create a task'],
	params: { title: { type: 'text', verbatim: true, question: 'What should the task be called?' } },
});

describe('isAskedFor', () => {
	it.each([
		'New task: fix the cart totals',
		'I want to create a new task.',
		'can you add a quick task for the totals',
		'please create a task',
	])('%s → asked', (text) => expect(isAskedFor(newTask, text)).toBe(true));

	it.each([
		"Okay, can you use Solo to also add the, uh, like, what's currently blocking them?",
		'add tests for the totals, that is the task',
		'this task is new to me',
		'open task 4',
		'',
	])('%s → not asked', (text) => expect(isAskedFor(newTask, text)).toBe(false));

	it('an action with no phrases → any words may mean it', () =>
		expect(isAskedFor(action(), 'whatever')).toBe(true));
});

describe('askedFor', () => {
	const candidate: Candidate = {
		kind: 'action',
		key: 'p1.new_task',
		label: newTask.label,
		action: newTask,
		paneId: 'p1',
		resultId: 'r1',
	};
	const kept = (params: Partial<Parameters<typeof askedFor>[0]>) =>
		askedFor({
			candidates: [candidate],
			text: 'new task: totals',
			isReworded: false,
			offered: [],
			isTalking: false,
			...params,
		}).length;

	it('said by the person → kept', () => expect(kept({})).toBe(1));
	it('not said → dropped', () => expect(kept({ text: 'fix the totals' })).toBe(0));
	it("only a model's wording says it → dropped", () => expect(kept({ isReworded: true })).toBe(0));
	it('just offered, then "yes" → kept', () =>
		expect(kept({ text: 'yes', offered: ['p1.new_task'] })).toBe(1));

	it.each([
		'new task: fix the totals',
		'Okay, um, add a task to fix the totals',
		'I want to create a new task',
		'No, add a task.',
		"I'd like to add a task",
		'I’d like to create a new task',
		'I think we need a new task',
		'Alright, new task',
		'In store-api, add a task to backfill the payments',
		'In the store front workstream, add a task to backfill the payments',
	])('talking with a session, "%s" → still asked of Chat', (text) =>
		expect(kept({ text, isTalking: true })).toBe(1),
	);

	it.each([
		'Can you create a new task to fix the totals?',
		'So I left a note about the logo. Can you come up with mockups, and create a new task with this',
		'The totals are off, add a task for it',
		'Could you add a task',
		'Create a new task with this',
		'create a task for this please',
		'In the last run the totals broke, so add a task',
	])('talking with a session, "%s" → its message', (text) => {
		expect(kept({ text, isTalking: true })).toBe(0);
		expect(kept({ text })).toBe(1);
	});

	it("one that runs on its exact words only → never a model's pick", () => {
		const exact = (isOnly: boolean): Candidate => ({
			...candidate,
			action: action({ exact: { words: ['close task 4'], isOnly } }),
		});

		expect(kept({ candidates: [exact(true)], text: 'close task 4 and 5' })).toBe(0);
		expect(kept({ candidates: [exact(false)], text: 'open it' })).toBe(1);
	});
});

describe('ownTextOf', () => {
	const own = (request: string, piece = request) => ownTextOf({ action: newTask, request, piece });

	it.each([
		['I want to create a new task', ''],
		['New task, please.', ''],
		['new task: fix the cart totals', 'fix the cart totals'],
		['add a task to fix the cart totals', 'fix the cart totals'],
		['create a new task called Cart totals', 'Cart totals'],
	])('%s → “%s”', (request, want) => expect(own(request)).toBe(want));

	it('the part a model pointed out → kept as it is', () =>
		expect(own('new task for the shop: fix the totals', 'fix the totals')).toBe('fix the totals'));

	it.each([
		['I want to create a new task', 'create a new task'],
		["Okay, I'd like to add a task", "I'd like to add a task"],
		['Alright, I’d like to add a task', 'I’d like to add a task'],
	])('%s, the asking itself pointed out → no text', (request, piece) =>
		expect(own(request, piece)).toBe(''),
	);
});

describe('unansweredOf', () => {
	it('no value, or a blank one → its question', () => {
		const asked = { field: 'title', question: 'What should the task be called?' };

		expect(unansweredOf(newTask, {})).toEqual(asked);
		expect(unansweredOf(newTask, { title: ' ' })).toEqual(asked);
	});

	it('a value → nothing to ask', () =>
		expect(unansweredOf(newTask, { title: 'Totals' })).toBeNull());
});
