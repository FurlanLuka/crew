import { describe, expect, it } from 'bun:test';
import { task } from './spec-fixtures.js';
import { listClosedTasks, SHOWN_CLOSED, storyOf } from './task-story.js';

const NOW = Date.parse('2026-12-01T11:00:00Z');

describe('storyOf', () => {
	it('its own facts, then its runs, a limit it hit, the hand-over and who opened it', () => {
		const story = storyOf(
			task(1, {
				summary: 'Which cart?',
				facts: [{ label: 'Branch', value: 'task/ab1' }],
				rounds: { count: 2 },
				budget: { spent: 5, limit: 5 },
				isHanded: true,
				from: 'store-api/main',
			}),
			NOW,
		);

		expect(story.sentence).toBe('Which cart?');
		expect(story.facts).toEqual([
			{ label: 'Branch', value: 'task/ab1' },
			{ label: 'Runs', value: '2 runs' },
			{ label: 'Stopped', value: 'It spent its $5' },
			{ label: 'Handed', value: 'To the main session' },
			{ label: 'From', value: 'store-api/main' },
		]);
	});

	it('one that never ran → no facts', () => expect(storyOf(task(1), NOW).facts).toEqual([]));
});

describe('listClosedTasks', () => {
	const closed = (n: number, workstream = 'store-front/main') =>
		task(n, {
			ref: `${workstream}#${n}`,
			workstream,
			isClosed: true,
			closed: new Date(NOW + n * 1000).toISOString(),
		});

	it("a workstream's, newest first; none named → every one's", () => {
		const tasks = [closed(1), task(2), closed(3), closed(4, 'store-api/main')];

		expect(listClosedTasks(tasks, 'store-front/main').tasks.map((each) => each.n)).toEqual([3, 1]);
		expect(listClosedTasks(tasks).tasks.map((each) => each.n)).toEqual([4, 3, 1]);
	});

	it('more than fit → the newest, the rest counted', () => {
		const { tasks, total } = listClosedTasks(
			Array.from({ length: SHOWN_CLOSED + 3 }, (_, index) => closed(index + 1)),
		);

		expect(tasks).toHaveLength(SHOWN_CLOSED);
		expect(total).toBe(SHOWN_CLOSED + 3);
	});
});
