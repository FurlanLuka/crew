import { describe, expect, it } from 'bun:test';
import { readTaskReply } from './task-claims.js';

describe('readTaskReply', () => {
	const task = { n: 3, id: 'a1b2c3', title: 'Fix the cart total', run: { id: 'r1' } };

	it.each([
		['the task', { code: 0, stdout: JSON.stringify(task), stderr: '' }, { ok: true, task }],
		[
			"crew's refusal, in its words",
			{ code: 1, stdout: '', stderr: 'Error: task 3 not started: 3 runs, its limit\n' },
			{ ok: false, reason: 'task 3 not started: 3 runs, its limit' },
		],
		[
			'nothing readable',
			{ code: 0, stdout: 'Started store-front/main#3\n', stderr: '' },
			{ ok: false, reason: 'crew answered nothing' },
		],
	])('%s', (_, result, reply) => {
		expect(readTaskReply(result)).toEqual(reply as never);
	});
});
