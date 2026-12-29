import { describe, expect, it } from 'bun:test';
import type { ApiEvent } from '../../api/schema.js';
import {
	type ResourceKey,
	failLoading,
	finishLoading,
	keyId,
	keysToRefetch,
	pathOf,
	planRefetch,
	schemaOf,
	startLoading,
} from './cache.js';
import { summary } from './spec-fixtures.js';

const SESSION: ResourceKey = { kind: 'session', ref: 'store-front/main' };
const TASK_SESSION: ResourceKey = { kind: 'session', ref: 'store-front/main#2' };
const OTHER: ResourceKey = { kind: 'session', ref: 'store-api/main' };
const RUNS: ResourceKey = { kind: 'runs', ref: 'store-front/main' };
const SERVERS: ResourceKey = { kind: 'servers', workstream: 'store-front/main' };
const LOGS: ResourceKey = { kind: 'logs', workstream: 'store-front/main', server: 'web' };
const LISTS: ResourceKey[] = [
	{ kind: 'sessions' },
	{ kind: 'workstreams' },
	{ kind: 'asks' },
	{ kind: 'denials' },
	{ kind: 'machines' },
	{ kind: 'status' },
	{ kind: 'tools' },
	{ kind: 'tasks' },
];
const ALL = [...LISTS, SESSION, TASK_SESSION, OTHER, RUNS, SERVERS, LOGS];

const refetched = (event: ApiEvent): string[] => keysToRefetch([event], ALL).map(keyId);

describe('keysToRefetch', () => {
	it('hello → everything shown: there are no resume ids', () => {
		expect(refetched({ type: 'hello', seq: 1 })).toEqual(ALL.map(keyId));
	});

	it("a session's draft or stream moving on → only its own read, never the lists", () => {
		expect(refetched({ type: 'session_streamed', ref: 'store-front/main' })).toEqual([
			'session:store-front/main',
		]);
	});

	it("a session's change → the lists that show it and its own reads, never another session's", () => {
		expect(refetched({ type: 'session_changed', ref: 'store-front/main' })).toEqual([
			'sessions',
			'workstreams',
			'session:store-front/main',
			'runs:store-front/main',
		]);
	});

	it("an ask → the asks and the asking session's read", () => {
		expect(refetched({ type: 'ask_opened', askId: 'a1', ref: 'store-api/main' })).toEqual([
			'asks',
			'session:store-api/main',
		]);
	});

	it('a blocked call → the denials and its session', () => {
		expect(refetched({ type: 'denial_closed', denialId: 'd1', ref: 'store-front/main' })).toEqual([
			'denials',
			'session:store-front/main',
		]);
	});

	it("a task → the task lists, its workstream's read (which lists it) and its own session", () => {
		expect(
			refetched({
				type: 'task_changed',
				ref: 'store-front/main#2',
				workstream: 'store-front/main',
			}),
		).toEqual(['workstreams', 'tasks', 'session:store-front/main', 'session:store-front/main#2']);
	});

	it("a workstream's servers → its servers card, its logs and the workstreams list", () => {
		expect(refetched({ type: 'server_changed', workstream: 'store-front/main' })).toEqual([
			'workstreams',
			'servers:store-front/main',
			'logs:store-front/main:web',
		]);
		expect(refetched({ type: 'server_changed', workstream: 'store-api/main' })).toEqual([
			'workstreams',
		]);
	});

	it('a machine → machines and the lists whose reach it changes; a tool → tools', () => {
		expect(refetched({ type: 'machine_changed', id: 'vm1' })).toEqual([
			'sessions',
			'workstreams',
			'machines',
		]);
		expect(refetched({ type: 'tool_changed', id: 'review' })).toEqual(['tools']);
	});

	it('the active order, or the status, changed → its list alone', () => {
		expect(refetched({ type: 'active_changed' })).toEqual(['sessions']);
		expect(refetched({ type: 'status_changed' })).toEqual(['status']);
	});

	it('a burst → each key once', () => {
		const events: ApiEvent[] = [
			{ type: 'session_changed', ref: 'store-front/main' },
			{ type: 'session_changed', ref: 'store-front/main' },
			{ type: 'ask_opened', askId: 'a1', ref: 'store-front/main' },
		];

		expect(keysToRefetch(events, [SESSION, { kind: 'asks' }]).map(keyId)).toEqual([
			'session:store-front/main',
			'asks',
		]);
	});
});

describe('planRefetch', () => {
	const ref = 'a/main';
	const ROW: ResourceKey = { kind: 'session', ref, limit: 30 };
	const FULL: ResourceKey = { kind: 'session', ref };

	it.each([
		[
			'its session streams → only the row waits',
			[{ type: 'session_streamed', ref }],
			[FULL],
			[ROW],
		],
		[
			'it changes too → nothing waits',
			[
				{ type: 'session_streamed', ref },
				{ type: 'session_changed', ref },
			],
			[ROW, FULL],
			[],
		],
		['hello → nothing waits', [{ type: 'hello', seq: 1 }], [ROW, FULL], []],
		['another session → neither', [{ type: 'session_streamed', ref: 'b/main' }], [], []],
	] as [string, ApiEvent[], ResourceKey[], ResourceKey[]][])('%s', (_name, events, now, later) => {
		expect(planRefetch(events, [ROW, FULL])).toEqual({ now, later });
	});
});

describe('pathOf', () => {
	it("a ref's slash and a task's # go encoded, as the API reads them", () => {
		expect(pathOf(TASK_SESSION)).toBe('/sessions/store-front%2Fmain%232');
		expect(pathOf({ kind: 'runs', ref: 'vm1:store/main' })).toBe(
			'/sessions/vm1%3Astore%2Fmain/runs',
		);
		expect(pathOf(LOGS)).toBe('/workstreams/store-front%2Fmain/servers/web/logs?lines=200');
		expect(pathOf({ kind: 'asks' })).toBe('/asks');
		expect(pathOf({ kind: 'session', ref: 'a/main', limit: 4 })).toBe('/sessions/a%2Fmain?limit=4');
	});

	it("a sidebar row's small page is its own key, refetched by its session's events", () => {
		const entry: ResourceKey = { kind: 'session', ref: 'store-front/main', limit: 4 };

		expect(keyId(entry)).toBe('session:store-front/main:4');
		expect(keysToRefetch([{ type: 'session_changed', ref: 'store-front/main' }], [entry])).toEqual([
			entry,
		]);
	});
});

describe('entries', () => {
	it('a reload keeps what was shown; a failure keeps it too, with why', () => {
		const ready = finishLoading({ n: 1 });

		expect(startLoading(ready)).toEqual({ status: 'loading', data: { n: 1 } });
		expect(failLoading(startLoading(ready), 'UNAVAILABLE', 'out of reach')).toEqual({
			status: 'error',
			data: { n: 1 },
			code: 'UNAVAILABLE',
			message: 'out of reach',
		});
		expect(startLoading(undefined)).toEqual({ status: 'loading', data: null });
	});
});

describe('schemaOf', () => {
	it('the sessions of a server that lists no active ones → those that say they are', () => {
		const sessions = [summary('a/main'), summary('b/main', { isActive: false }), summary('c/main')];
		const read = (reply: object) => schemaOf({ kind: 'sessions' }).parse(reply);

		expect(read({ sessions })).toMatchObject({ active: ['a/main', 'c/main'] });
		expect(read({ sessions, active: ['c/main', 'a/main'] })).toMatchObject({
			active: ['c/main', 'a/main'],
		});
	});
});
