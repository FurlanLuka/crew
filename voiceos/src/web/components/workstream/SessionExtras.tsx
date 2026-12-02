// The sidebar's last sections: the workstream's dev servers (beside its main session: a task has
// none of its own), the sub-agents at work in the session on screen, and other sessions' asks of it.
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import type { Session, State } from '../../../shared/protocol.js';
import { useCrew } from '../../setup/api.js';
import { hasDevServers } from '../../setup/derive.js';
import type { CrewMember, CrewProject } from '../../setup/types.js';
import type { Dispatch } from '../../types.js';
import { DevPanel } from '../DevPanel.js';
import { PeerRunsPanel } from '../PeerRunsPanel.js';
import { SubagentsPanel } from '../SubagentsPanel.js';
import type { SessionDialogs } from '../use-session-dialogs.js';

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

interface SessionExtrasProps {
	state: State;
	main: Session;
	// The session on screen: the main session or a task of it.
	session: Session;
	dispatch: Dispatch;
	dialogs: SessionDialogs;
}

export const SessionExtras = ({ state, main, session, dispatch, dialogs }: SessionExtrasProps) => {
	const servers = state.devServers[main.ref] ?? [];
	const isDevStarting = state.devStarting.includes(main.ref);
	// Running servers show even before crew's reads answer.
	const isDevShown = useHasDevServers(main) || servers.length > 0 || isDevStarting;

	return (
		<>
			{session.ref === main.ref && isDevShown && (
				<DevPanel
					worktree={main.ref}
					servers={servers}
					isStarting={isDevStarting}
					offer={state.devOffer}
					dispatch={dispatch}
				/>
			)}
			<SubagentsPanel subagents={session.subagents} onOpen={dialogs.openTask} />
			<PeerRunsPanel
				runs={session.peerRuns}
				onOpen={(requestId) => dialogs.openPeer({ ref: session.ref, requestId })}
			/>
		</>
	);
};
