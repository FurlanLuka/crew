// The shared lists as the cards follow them, live: one read each, kept fresh by the event stream.
import { useMemo } from 'react';
import type { Overview } from './os-context.js';
import { toOverview } from './tools/overview.js';
import { useResource } from './use-os.js';

export const useOverviewData = (): Overview => {
	const sessions = useResource({ kind: 'sessions' });
	const asks = useResource({ kind: 'asks' });
	const denials = useResource({ kind: 'denials' });
	const workstreams = useResource({ kind: 'workstreams' });
	const tasks = useResource({ kind: 'tasks' });
	const machines = useResource({ kind: 'machines' });

	return useMemo(
		() => toOverview({ sessions, asks, denials, workstreams, tasks, machines }),
		[sessions, asks, denials, workstreams, tasks, machines],
	);
};
