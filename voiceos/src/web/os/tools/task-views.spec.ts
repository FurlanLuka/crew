import { describe, expect, it } from 'bun:test';
import { TOOL } from '../../../shared/os-tools.js';
import { task } from '../spec-fixtures.js';
import { closedTasks, taskDetails, taskDetailsActions } from './task-views.js';
import { byId, click, fakeApi, ids } from './tool-fixtures.js';

const CLOSED = task(3, { title: 'Coupon copy', isClosed: true, closed: '2026-12-02T10:00:00Z' });

describe("a task's details", () => {
	it('not started → open, start, close; once it ran → hand over, asked first', () => {
		expect(ids(taskDetailsActions({ task: task(1) }))).toEqual(['open', 'start', 'close_task']);

		const ran = taskDetailsActions({ task: task(1, { status: 'done', rounds: { count: 1 } }) });

		expect(ids(ran)).toEqual(['open', 'hand', 'close_task']);
		expect(byId(ran, 'hand').confirm).toBe('Hand Task 1 over to the main session?');
		expect(byId(ran, 'close_task').confirm).toContain('Close task #1');
	});

	it('closed → reopen, or back to the closed ones of its workstream', async () => {
		const actions = taskDetailsActions({ task: CLOSED });

		expect(ids(actions)).toEqual(['reopen', 'closed']);
		expect(byId(actions, 'closed')).toMatchObject({
			tool: TOOL.closedTasks,
			args: { workstream: 'store-front/main' },
		});

		const { result, acts } = await click(byId(actions, 'reopen'));

		expect(acts).toEqual([{ method: 'POST', path: '/tasks/store-front%2Fmain%233/reopen' }]);
		expect(result).toMatchObject({ status: 'done', speech: 'Reopened Coupon copy.' });
	});

	it('gone → nothing to do with it', async () => {
		const { api } = fakeApi({ tasks: { tasks: [] } });
		const data = await taskDetails.load({ fields: { ref: CLOSED.ref }, api });

		expect(data).toEqual({ task: null });
		expect(taskDetailsActions(data)).toEqual([]);
	});
});

describe('the closed tasks', () => {
	it("a workstream's → each opens its details or reopens; the way back is its open ones", async () => {
		const { api } = fakeApi({ tasks: { tasks: [task(1), CLOSED] } });
		const fields = { workstream: 'store-front/main' };
		const data = await closedTasks.load({ fields, api });
		const actions = closedTasks.actions({ data, fields, self: closedTasks } as never);

		expect(data.total).toBe(1);
		expect(ids(actions)).toEqual([`open:${CLOSED.ref}`, `reopen:${CLOSED.ref}`, 'tasks']);
		expect(byId(actions, `open:${CLOSED.ref}`).tool).toBe(TOOL.taskDetails);
	});

	it("every workstream's → no open card to go back to", () => {
		const data = { tasks: [CLOSED], total: 1 };

		expect(ids(closedTasks.actions({ data, fields: {}, self: closedTasks } as never))).toEqual([
			`open:${CLOSED.ref}`,
			`reopen:${CLOSED.ref}`,
		]);
	});
});
