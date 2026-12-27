// A session whose workstream is gone leaves the page, rather than taking words nothing works on.
import { useEffect } from 'react';
import type { ViewPane } from '../../shared/os-protocol.js';
import { baseRef, isSetupRef } from '../../shared/machine-ref.js';
import { type Overview, useOsActions, useOverview } from './os-context.js';
import { screenOfPane } from './tools/screens.js';
import { useSessionClient } from './workspace/use-workspace.js';

type Lists = Pick<Overview, 'sessions' | 'isLoaded' | 'error'>;

// Whether a pane shows a session of a workstream crew no longer has. A machine out of reach keeps its own
// in the list, so it is never taken for one.
export const isRemovedPane = (
	pane: Pick<ViewPane, 'tool' | 'args'>,
	{ sessions, isLoaded, error }: Lists,
): boolean => {
	const screen = screenOfPane(pane);

	return (
		isLoaded &&
		error === null &&
		screen?.kind === 'session' &&
		!isSetupRef(screen.ref) &&
		!sessions.some((session) => session.ref === baseRef(screen.ref))
	);
};

export const withoutRemoved = <G extends { panes: ViewPane[] }>(groups: G[], lists: Lists): G[] =>
	groups.filter(({ panes: [main] }) => !main || !isRemovedPane(main, lists));

export const useCloseRemoved = (main: ViewPane | undefined): void => {
	const workspace = useSessionClient();
	const overview = useOverview();
	const { toast } = useOsActions();
	const gone = main && isRemovedPane(main, overview) ? main : null;
	const goneId = gone?.id;
	const title = gone?.title;

	useEffect(() => {
		if (goneId) {
			workspace.close(goneId);
			toast(`${title} was removed, so its session closed.`);
		}
	}, [goneId, title, workspace, toast]);
};
