// The sidebar's last section: the workstream's dev servers, beside its main session only (a task has
// none of its own), and only when the workstream has any.
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import type { Session, State } from '../../../shared/protocol.js';
import { useCrew } from '../../setup/api.js';
import { hasDevServers } from '../../setup/derive.js';
import type { CrewMember, CrewProject } from '../../setup/types.js';
import type { Dispatch } from '../../types.js';
import { DevPanel } from '../DevPanel.js';

// Whether any of the workstream's repos has a dev server recorded, from crew. A plain session has
// none to ask about.
const useHasDevServers = (main: Session): boolean => {
	const machine = readMachine(main.ref);
	const members = useCrew<CrewMember[]>(
		machine,
		main.isChat ? null : { type: 'show', ref: toLocalRef(main.ref) },
	);
	const projects = useCrew<CrewProject[]>(machine, main.isChat ? null : { type: 'ls_projects' });

	return hasDevServers(members.data ?? [], projects.data ?? []);
};

interface WorkstreamDevServersProps {
	state: State;
	main: Session;
	// The session on screen: the main session or a task of it.
	session: Session;
	dispatch: Dispatch;
}

export const WorkstreamDevServers = ({
	state,
	main,
	session,
	dispatch,
}: WorkstreamDevServersProps) => {
	const servers = state.devServers[main.ref] ?? [];
	const isDevStarting = state.devStarting.includes(main.ref);
	// Running servers show even before crew's reads answer.
	const isDevShown = useHasDevServers(main) || servers.length > 0 || isDevStarting;

	if (session.ref !== main.ref || !isDevShown) {
		return null;
	}

	return (
		<DevPanel
			worktree={main.ref}
			servers={servers}
			isStarting={isDevStarting}
			offer={state.devOffer}
			dispatch={dispatch}
		/>
	);
};
