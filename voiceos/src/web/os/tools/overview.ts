// The lists every pane reads from (sessions, asks, blocked calls, workstreams, tasks, machines, Chat's
// groups), built
// one way for the cards (what they follow live) and for a loader (each read fresh, into the same
// cache).
import type { Entry, ResourceData } from '../cache.js';
import type { OsClient } from '../client.js';
import type { Overview } from '../os-context.js';

export const OVERVIEW_KINDS = [
	'sessions',
	'asks',
	'denials',
	'workstreams',
	'tasks',
	'machines',
	'groups',
] as const;

type OverviewKind = (typeof OVERVIEW_KINDS)[number];

export type OverviewEntries = { [K in OverviewKind]: Entry<ResourceData[K]> | undefined };

// Settled: each list has its data or its refusal, so a failed one never holds the tab on Loading, and
// a list read again keeps its data meanwhile, so the tab never goes back to Loading.
export const toOverview = (entries: OverviewEntries): Overview => {
	const all = OVERVIEW_KINDS.map((kind) => entries[kind]);

	return {
		sessions: entries.sessions?.data?.sessions ?? [],
		asks: entries.asks?.data?.asks ?? [],
		denials: entries.denials?.data?.denials ?? [],
		workstreams: entries.workstreams?.data?.workstreams ?? [],
		tasks: entries.tasks?.data?.tasks ?? [],
		machines: entries.machines?.data?.machines ?? [],
		groups: entries.groups?.data?.groups ?? [],
		active: entries.groups?.data?.active ?? [],
		isLoaded: all.every((entry) => Boolean(entry?.data) || entry?.status === 'error'),
		error: all.find((entry) => entry?.status === 'error')?.message ?? null,
	};
};

export const loadOverview = async (api: OsClient): Promise<Overview> => {
	const [sessions, asks, denials, workstreams, tasks, machines, groups] = await Promise.all([
		api.load({ kind: 'sessions' }),
		api.load({ kind: 'asks' }),
		api.load({ kind: 'denials' }),
		api.load({ kind: 'workstreams' }),
		api.load({ kind: 'tasks' }),
		api.load({ kind: 'machines' }),
		api.load({ kind: 'groups' }),
	]);
	const ready = <T>(data: T): Entry<T> => ({ status: 'ready', data });

	return toOverview({
		sessions: ready(sessions),
		asks: ready(asks),
		denials: ready(denials),
		workstreams: ready(workstreams),
		tasks: ready(tasks),
		machines: ready(machines),
		groups: ready(groups),
	});
};
