import { describe, expect, it } from 'bun:test';
import { answerBodySchema, type ApiAsk } from '../../api/schema.js';
import type { Action } from '../../shared/protocol.js';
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
	it.each<[Action, string, string, unknown]>([
		[
			{ type: 'answer_permission', askId: 'a/1', decision: 'always' },
			'POST',
			'/asks/a%2F1/answer',
			{ kind: 'permission', decision: 'always' },
		],
		[
			{ type: 'answer_permission', askId: 'a1', decision: 'deny', message: 'use npm' },
			'POST',
			'/asks/a1/answer',
			{ kind: 'permission', decision: 'deny', message: 'use npm' },
		],
		[
			{ type: 'answer_question', askId: 'q1', answers: { 'Which?': 'A' } },
			'POST',
			'/asks/q1/answer',
			{ kind: 'question', answers: { 'Which?': 'A' } },
		],
		[
			{ type: 'decline_question', askId: 'q1' },
			'POST',
			'/asks/q1/answer',
			{ kind: 'question', decline: true },
		],
		[
			{ type: 'answer_plan', askId: 'p1', isApproved: false, message: 'smaller' },
			'POST',
			'/asks/p1/answer',
			{ kind: 'plan', isApproved: false, message: 'smaller' },
		],
		[
			{ type: 'answer_command', askId: 'c1', isApproved: true },
			'POST',
			'/asks/c1/answer',
			{ kind: 'command', isApproved: true },
		],
		[
			{ type: 'answer_redirect', askId: 'r1', isApproved: false },
			'POST',
			'/asks/r1/answer',
			{ kind: 'redirect', isApproved: false },
		],
		[
			{ type: 'answer_peer', askId: 's1', isApproved: true },
			'POST',
			'/asks/s1/answer',
			{ kind: 'secret', isApproved: true },
		],
	])('%j → the answer the API takes', (action, method, path, body) => {
		const request = toApiRequest(action);

		expect(request).toEqual({ method: method as 'POST', path, body });
		expect(answerBodySchema.safeParse(request?.body).success).toBe(true);
	});

	it('blocked calls, queued words, the box and its chips → their routes', () => {
		const ref = 'store-front/main#2';

		expect(toApiRequest({ type: 'allow_denied', denialId: 'd1' })).toEqual({
			method: 'POST',
			path: '/denials/d1/allow',
		});
		expect(toApiRequest({ type: 'dismiss_denial', denialId: 'd1' })).toEqual({
			method: 'POST',
			path: '/denials/d1/dismiss',
		});
		expect(toApiRequest({ type: 'promote_queued', ref, queuedId: 'q1' })?.path).toBe(
			'/sessions/store-front%2Fmain%232/queue/q1/send-now',
		);
		expect(toApiRequest({ type: 'cancel_queued', ref, queuedId: 'q1' })?.method).toBe('DELETE');
		expect(toApiRequest({ type: 'send', ref, text: '/compact' })).toEqual({
			method: 'POST',
			path: '/sessions/store-front%2Fmain%232/send',
			body: { text: '/compact' },
		});
		expect(toApiRequest({ type: 'set_mode', ref, mode: 'plan', by: 'page' })?.body).toEqual({
			mode: 'plan',
		});
		expect(toApiRequest({ type: 'attachment_removed', ref, id: 'f1' })).toEqual({
			method: 'DELETE',
			path: '/sessions/store-front%2Fmain%232/attachments/f1',
		});
	});

	it('an Action the tab has no API for → null', () => {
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

	it('interrupt and activate go to their session', () => {
		expect(toApiRequest({ type: 'interrupt', ref: 'vm1:a/main' })?.path).toBe(
			'/sessions/vm1%3Aa%2Fmain/interrupt',
		);
		expect(toApiRequest({ type: 'activate', ref: 'crew/main' })?.path).toBe(
			'/sessions/crew%2Fmain/activate',
		);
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
