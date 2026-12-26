import { describe, expect, it } from 'bun:test';
import type { ApiAsk } from '../../api/schema.js';
import {
	describeRefusal,
	fixServerRequest,
	serversRequest,
	taskCreateRequest,
	taskRequest,
	toStreamItem,
	toStreamView,
	toolRunRequest,
} from './adapt.js';
import { permission, session } from './spec-fixtures.js';

describe('toStreamItem', () => {
	it('a status this page does not know → its first, never a crash', () => {
		expect(
			toStreamItem({
				id: 'x',
				at: 1,
				kind: 'aside',
				question: 'q',
				answer: null,
				status: 'pondering',
			}),
		).toMatchObject({ status: 'asking' });
		expect(
			toStreamItem({
				id: 'y',
				at: 1,
				kind: 'aside',
				question: 'q',
				answer: 'a',
				status: 'answered',
			}),
		).toMatchObject({ status: 'answered' });
	});
});

describe('describeRefusal', () => {
	it('an ask answered elsewhere says so; others keep their message', () => {
		expect(describeRefusal('ASK_NOT_OPEN', 'x')).toContain('already answered');
		expect(describeRefusal('TASK_CLOSED', 'Task a#1 is closed.')).toBe('Task a#1 is closed.');
	});
});

describe('request builders', () => {
	it("a machine's ref, a task's # and spaces each stay one segment", () => {
		expect(taskRequest('vm1:store-front/main#2', 'hand')).toEqual({
			method: 'POST',
			path: '/tasks/vm1%3Astore-front%2Fmain%232/hand',
		});
		expect(serversRequest('vm1:signals/wrk1', 'restart').path).toBe(
			'/workstreams/vm1%3Asignals%2Fwrk1/servers/restart',
		);
		expect(fixServerRequest('store-api/main', 'queue worker').path).toBe(
			'/workstreams/store-api%2Fmain/servers/queue%20worker/fix',
		);
		expect(toolRunRequest('seed demo', 'vm1:admin/main', 'main')).toEqual({
			method: 'POST',
			path: '/tools/seed%20demo/run',
			body: { workstream: 'vm1:admin/main', where: 'main' },
		});
		expect(taskCreateRequest({ workstream: 'store-front/main', title: 'Fix the cart' })).toEqual({
			method: 'POST',
			path: '/tasks',
			body: { workstream: 'store-front/main', title: 'Fix the cart' },
		});
		expect(
			taskCreateRequest({
				workstream: 'store-front/main',
				title: 'Fix the cart',
				body: ' The totals. ',
				isFromMain: true,
			}).body,
		).toEqual({
			workstream: 'store-front/main',
			title: 'Fix the cart',
			body: 'The totals.',
			forkMain: true,
		});
	});
});

describe('toStreamView', () => {
	it('a running tool on its own line; thinking since the words; an ask waits on you; a draft has its caret', () => {
		const items = [
			{ id: 'u', at: 10, kind: 'user' as const, text: 'go' },
			{ id: 't', at: 12, kind: 'tool' as const, name: 'Read', summary: 'Read a.ts' },
		];
		const working = (overrides: Parameters<typeof session>[0]) =>
			toStreamView(session(overrides)).working;

		expect(working({ status: 'running', stream: { items, before: null } })).toEqual({
			kind: 'tool',
			itemId: 't',
			since: 12,
		});
		expect(
			working({ status: 'running', stream: { items: items.slice(0, 1), before: null } }),
		).toEqual({
			kind: 'thinking',
			since: 10,
		});
		expect(working({ status: 'running', draft: 'Here' })).toBeNull();
		expect(toStreamView(session({ status: 'running', draft: 'Here' })).draft).toBe('Here');
		expect(working({ asks: [permission] })).toEqual({ kind: 'waiting' });
		expect(working({})).toBeNull();
	});
});
