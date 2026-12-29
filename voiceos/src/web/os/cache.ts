// Chat's cache of chat API reads, pure: which resource a key names, which keys an event
// makes stale, and how an entry moves from loading to data. Events are id-only, so the cache never
// patches data from them: it refetches what they name.
import type { z } from 'zod';
import {
	type ApiEvent,
	askListSchema,
	denialListSchema,
	devLogsSchema,
	devServersSchema,
	machineListSchema,
	sessionListSchema,
	sessionRunsSchema,
	sessionSchema,
	statusSchema,
	taskListSchema,
	toolListSchema,
	workstreamListSchema,
} from '../../api/schema.js';
import { part } from './adapt.js';

export type ResourceKey =
	| { kind: 'sessions' }
	| { kind: 'workstreams' }
	| { kind: 'asks' }
	| { kind: 'denials' }
	| { kind: 'machines' }
	| { kind: 'tools' }
	| { kind: 'tasks' }
	| { kind: 'status' }
	// limit: a page smaller than the API's default (a sidebar row's few last items).
	| { kind: 'session'; ref: string; limit?: number }
	| { kind: 'runs'; ref: string }
	| { kind: 'servers'; workstream: string }
	| { kind: 'logs'; workstream: string; server: string };

export const LOG_LINES = 200;

const SCHEMAS = {
	sessions: sessionListSchema,
	workstreams: workstreamListSchema,
	asks: askListSchema,
	denials: denialListSchema,
	machines: machineListSchema,
	tools: toolListSchema,
	tasks: taskListSchema,
	status: statusSchema,
	session: sessionSchema,
	runs: sessionRunsSchema,
	servers: devServersSchema,
	logs: devLogsSchema,
} as const;

export type ResourceData = {
	[K in keyof typeof SCHEMAS]: z.infer<(typeof SCHEMAS)[K]>;
};

export const schemaOf = (key: ResourceKey): z.ZodType => SCHEMAS[key.kind];

// One string per resource: the cache's own key and, with the kind, its address.
export const keyId = (key: ResourceKey): string => {
	switch (key.kind) {
		case 'session':
			return key.limit === undefined ? `session:${key.ref}` : `session:${key.ref}:${key.limit}`;
		case 'runs':
			return `runs:${key.ref}`;
		case 'servers':
			return `servers:${key.workstream}`;
		case 'logs':
			return `logs:${key.workstream}:${key.server}`;
		default:
			return key.kind;
	}
};

// The path under /api/v1.
export const pathOf = (key: ResourceKey): string => {
	switch (key.kind) {
		case 'session':
			return key.limit === undefined
				? `/sessions/${part(key.ref)}`
				: `/sessions/${part(key.ref)}?limit=${key.limit}`;
		case 'runs':
			return `/sessions/${part(key.ref)}/runs`;
		case 'servers':
			return `/workstreams/${part(key.workstream)}/servers`;
		case 'logs':
			return `/workstreams/${part(key.workstream)}/servers/${part(key.server)}/logs?lines=${LOG_LINES}`;
		default:
			return `/${key.kind}`;
	}
};

// A session's change touches the lists that show it and its own reads; a workstream's servers their
// card and its logs.
const isTouchedBy = (event: ApiEvent, key: ResourceKey): boolean => {
	switch (event.type) {
		case 'hello':
			return true;
		// Only its conversation moved on: its own read changes, never the lists that show it.
		case 'session_streamed':
			return key.kind === 'session' && key.ref === event.ref;
		case 'session_added':
		case 'session_removed':
		case 'session_changed':
			return (
				key.kind === 'sessions' ||
				key.kind === 'workstreams' ||
				((key.kind === 'session' || key.kind === 'runs') && key.ref === event.ref)
			);
		case 'ask_opened':
		case 'ask_answered':
			return key.kind === 'asks' || (key.kind === 'session' && key.ref === event.ref);
		case 'denial_opened':
		case 'denial_closed':
			return key.kind === 'denials' || (key.kind === 'session' && key.ref === event.ref);
		case 'task_changed':
			return (
				key.kind === 'tasks' ||
				key.kind === 'workstreams' ||
				(key.kind === 'session' && (key.ref === event.ref || key.ref === event.workstream))
			);
		case 'server_changed':
			return (
				key.kind === 'workstreams' ||
				((key.kind === 'servers' || key.kind === 'logs') && key.workstream === event.workstream)
			);
		case 'tool_changed':
			return key.kind === 'tools';
		case 'machine_changed':
			return key.kind === 'machines' || key.kind === 'sessions' || key.kind === 'workstreams';
		case 'active_changed':
			return key.kind === 'sessions';
		case 'status_changed':
			return key.kind === 'status';
	}
};

// Of the keys something on screen wants, the ones to fetch again, each once.
export const keysToRefetch = (events: ApiEvent[], wanted: ResourceKey[]): ResourceKey[] =>
	wanted.filter((key) => events.some((event) => isTouchedBy(event, key)));

export interface RefetchPlan {
	now: ResourceKey[];
	// Pages a session streaming would have read many times a second: held to one read in a while.
	later: ResourceKey[];
}

// A sidebar row's page, there for its last line: nobody reads along in it.
const isRowKey = (key: ResourceKey): boolean => key.kind === 'session' && key.limit !== undefined;

// shown: what is on screen. A row waits only when nothing but its session's conversation moved.
export const planRefetch = (events: ApiEvent[], shown: ResourceKey[]): RefetchPlan => {
	const changes = events.filter((event) => event.type !== 'session_streamed');
	const canWait = (key: ResourceKey) =>
		isRowKey(key) && !changes.some((event) => isTouchedBy(event, key));
	const touched = keysToRefetch(events, shown);

	return {
		now: touched.filter((key) => !canWait(key)),
		later: touched.filter(canWait),
	};
};

export type Entry<T = unknown> =
	| { status: 'loading'; data: T | null }
	| { status: 'ready'; data: T }
	// data: what it showed before the read failed, kept so a card does not go blank.
	| { status: 'error'; data: T | null; code: string; message: string };

export const startLoading = <T>(entry: Entry<T> | undefined): Entry<T> => ({
	status: 'loading',
	data: entry?.data ?? null,
});

export const finishLoading = <T>(data: T): Entry<T> => ({ status: 'ready', data });

export const failLoading = <T>(
	entry: Entry<T> | undefined,
	code: string,
	message: string,
): Entry<T> => ({ status: 'error', data: entry?.data ?? null, code, message });
