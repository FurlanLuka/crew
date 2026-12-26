import { describe, expect, it } from 'bun:test';
import type { TaskInfo } from '../shared/tasks.js';
import { describeStatusBlock } from './workstream.js';

const NOW = Date.parse('2026-12-01T10:10:00Z');

const task = (n: number, patch: Partial<TaskInfo> = {}): TaskInfo => ({
	n,
	id: `t${n}`,
	title: `Task ${n}`,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T10:00:00Z',
	updated: '2026-12-01T10:00:00Z',
	...patch,
});

describe('the status block', () => {
	it('a note not started: its status and its own text; nothing about budget or runs', () =>
		expect(
			describeStatusBlock(task(1, { body: 'Find out why.', budget: { limit: 5, spent: 0 } }), NOW),
		).toEqual({
			label: 'Not started',
			note: 'updated 10m ago',
			sentence: null,
			facts: [],
			body: 'Find out why.',
		}));

	it('a task that ran: its sentence and lines, then its runs; the brief is in its history', () => {
		const block = describeStatusBlock(
			task(1, {
				status: 'working',
				body: 'Find out why.',
				summary: 'Comparing the two.',
				facts: [{ label: 'Next', value: 'Read the fee pages' }],
				rounds: { count: 2 },
				run: { id: 'r', owner: 1, started: '2026-12-01T10:06:00Z' },
			}),
			NOW,
		);

		expect(block.sentence).toBe('Comparing the two.');
		expect(block.body).toBeNull();
		expect(block.facts).toEqual([
			{ label: 'Next', value: 'Read the fee pages' },
			{ label: 'Runs', value: '2 runs · this one started 4m ago' },
		]);
	});

	it('stopped at a limit, handed, from elsewhere → each a line', () =>
		expect(
			describeStatusBlock(
				task(1, {
					status: 'needs_you',
					rounds: { count: 3, limit: 3 },
					handed: '2026-12-01T10:08:00Z',
					from: 'vm1:admin/main',
				}),
				NOW,
			).facts,
		).toEqual([
			{ label: 'Runs', value: '3 runs' },
			{ label: 'Stopped', value: 'It 3 runs, its limit' },
			{ label: 'Handed', value: 'To the main session' },
			{ label: 'From', value: 'vm1:admin/main' },
		]));
});
