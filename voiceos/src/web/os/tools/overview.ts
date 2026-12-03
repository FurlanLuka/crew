// The lists every pane reads from (sessions, asks, blocked calls, workstreams, tasks, machines), for a
// loader: each read fresh, into the same cache the cards follow live.
import type { OsClient } from '../client.js';
import type { Overview } from '../os-context.js';

export const loadOverview = async (api: OsClient): Promise<Overview> => {
	const [sessions, asks, denials, workstreams, tasks, machines] = await Promise.all([
		api.load({ kind: 'sessions' }),
		api.load({ kind: 'asks' }),
		api.load({ kind: 'denials' }),
		api.load({ kind: 'workstreams' }),
		api.load({ kind: 'tasks' }),
		api.load({ kind: 'machines' }),
	]);

	return {
		sessions: sessions.sessions,
		asks: asks.asks,
		denials: denials.denials,
		workstreams: workstreams.workstreams,
		tasks: tasks.tasks,
		machines: machines.machines,
		isLoaded: true,
		error: null,
	};
};
