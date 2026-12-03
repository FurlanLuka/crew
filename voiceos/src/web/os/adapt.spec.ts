import { describe, expect, it } from 'bun:test';
import type { ApiAsk } from '../../api/schema.js';
import {
	describeRefusal,
	fixServerRequest,
	serversRequest,
	taskCreateRequest,
	taskRequest,
	toApiRequest,
	toPendingAsk,
	toStreamItem,
	toStreamView,
	toolRunRequest,
} from './adapt.js';
import { permission, session } from './spec-fixtures.js';

describe('toApiRequest', () => {
	const ref = 'store-front/main#2';

	it('the box, its chips and a file taken back → their routes', () => {
		expect(toApiRequest({ type: 'send', ref, text: '/compact' })).toEqual({
			method: 'POST',
			path: '/sessions/store-front%2Fmain%232/send',
			body: { text: '/compact' },
		});
		expect(toApiRequest({ type: 'set_mode', ref, mode: 'plan', by: 'page' })?.body).toEqual({
			mode: 'plan',
		});
		expect(toApiRequest({ type: 'set_model', ref, model: 'opus' })?.path).toBe(
			'/sessions/store-front%2Fmain%232/model',
		);
		expect(toApiRequest({ type: 'attachment_removed', ref, id: 'f1' })).toEqual({
			method: 'DELETE',
			path: '/sessions/store-front%2Fmain%232/attachments/f1',
		});
	});

	it('an answer, a blocked call, queued words → null: they are pane actions (tools/dispatch.ts)', () => {
		expect(toApiRequest({ type: 'answer_command', askId: 'c1', isApproved: true })).toBeNull();
		expect(toApiRequest({ type: 'allow_denied', denialId: 'd1' })).toBeNull();
		expect(toApiRequest({ type: 'promote_queued', ref, queuedId: 'q1' })).toBeNull();
		expect(toApiRequest({ type: 'switch_view', view: { kind: 'active' } })).toBeNull();
	});
});

describe('toPendingAsk', () => {
	it('the wire ask → the shape the sheets read, nothing of the server invented', () => {
		const ask: ApiAsk = { id: 'a1', ref: 'a/main', at: 1, kind: 'redirect', text: 'switch' };

		expect(toPendingAsk(ask)).toEqual({ ...ask, target: null });
		expect(
			toPendingAsk({ id: 'p', ref: 'a/main', at: 1, kind: 'plan', plan: '# Plan' }),
		).toMatchObject({ plan: '# Plan', input: {} });
	});
});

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
		expect(toolRunRequest('seed demo', 'vm1:admin/main')).toEqual({
			method: 'POST',
			path: '/tools/seed%20demo/run',
			body: { workstream: 'vm1:admin/main' },
		});
		expect(taskCreateRequest('store-front/main', 'Fix the cart')).toEqual({
			method: 'POST',
			path: '/tasks',
			body: { workstream: 'store-front/main', title: 'Fix the cart' },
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
