import { describe, expect, it } from 'bun:test';
import { addCostTotal, buildTaskOrientation, readRunSpent, startRunSpend } from './task-run.js';

describe('buildTaskOrientation', () => {
	it('a task with repos → it already works in its scratch copy: nothing to enter', () => {
		const text = buildTaskOrientation({
			ref: 'store-front/main#3',
			id: 'a1b2c3',
			isRepoless: false,
		});

		expect(text).not.toContain('EnterWorktree');
		expect(text).toContain('the folder you start in');
		expect(text).toContain('task/a1b2c3');
		expect(text).toContain('Call hand_over only when the developer asks you to');
		expect(text).not.toContain('set_status done and hand_over');
	});

	it('a repo-less workstream → its folder', () => {
		const text = buildTaskOrientation({ ref: 'notes/research#1', id: 'd4e5f6', isRepoless: true });

		expect(text).not.toContain('EnterWorktree');
		expect(text).toContain('work in its folder');
	});
});

describe("a run's spend from the SDK's running totals", () => {
	const spentAfter = (totals: readonly number[], base = 0) =>
		readRunSpent(totals.reduce(addCostTotal, startRunSpend(base)));

	it.each([
		{
			totals: [0.4, 0.8, 1.3],
			base: 0,
			spent: 1.3,
			why: 'rising totals: the latest, never the sum',
		},
		{ totals: [2.4, 2.8], base: 2, spent: 0.8, why: 'resumed: only what this run adds' },
		{
			totals: [0.4, 0, 0.9],
			base: 0,
			spent: 0.9,
			why: 'a zeroed result (an interrupt) says nothing',
		},
		{
			totals: [1, 0.3, 0.5],
			base: 0,
			spent: 1.5,
			why: 'a /clear starts the total over, the earlier kept',
		},
		{ totals: [0.4], base: 2, spent: 0.4, why: 'a resume that started fresh: all of it' },
		{ totals: [], base: 2, spent: 0, why: 'no turn: nothing' },
	])('$why → $spent', ({ totals, base, spent }) => expect(spentAfter(totals, base)).toBe(spent));
});
