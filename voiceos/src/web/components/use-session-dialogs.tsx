// What opens from a session's stream: a sub-agent's transcript from its Agent line, an asked copy's
// steps from the asker's card — and a sub-agent of the workstream's other sessions, from the agents
// badge on its row. The desktop and the phone draw the same dialogs.
import { type ReactNode, useState } from 'react';
import { readSessionLabel } from '../../shared/machines.js';
import type { PeerRun, Session, State, StreamItem } from '../../shared/protocol.js';
import { findPeerRun } from '../../state/peer-runs.js';
import { findRunFor, isRunRunning } from '../derive.js';
import { PeerRunDialog } from './PeerRunDialog.js';
import { SubagentDialog } from './SubagentDialog.js';

interface PeerOpen {
	ref: string;
	requestId: string;
}

interface RunOpen {
	ref: string;
	taskId: string;
}

export interface SessionDialogs {
	// What clicking a stream item opens, if anything.
	openFor: (item: StreamItem) => (() => void) | null;
	peerRunFor: (item: StreamItem) => PeerRun | null;
	// A running sub-agent's transcript, of this session or another of its workstream.
	openAgent: (ref: string, taskId: string) => void;
	dialogs: ReactNode;
}

export const useSessionDialogs = (session: Session, state: State): SessionDialogs => {
	const [openRunOf, setOpenRunOf] = useState<RunOpen | null>(null);
	const runSession = openRunOf ? state.sessions[openRunOf.ref] : undefined;
	const openRun = runSession?.subagentRuns.find((run) => run.taskId === openRunOf?.taskId) ?? null;
	// A copy's steps, kept on the asked session, opened from this session's card when it asked.
	const [openPeer, setOpenPeer] = useState<PeerOpen | null>(null);
	const openPeerRun = openPeer
		? findPeerRun(state.sessions[openPeer.ref], openPeer.requestId)
		: undefined;
	const peerRunFor = (item: StreamItem) =>
		item.kind === 'session_ask' && item.peerRef
			? (findPeerRun(state.sessions[item.peerRef], item.requestId) ?? null)
			: null;

	const openFor = (item: StreamItem) => {
		if (item.kind === 'session_ask') {
			const peerRef = item.peerRef;

			return peerRef && item.request === 'ask' && peerRunFor(item)
				? () => setOpenPeer({ ref: peerRef, requestId: item.requestId })
				: null;
		}

		const run = item.kind === 'tool' ? findRunFor(session, item.toolUseId) : null;

		return run ? () => setOpenRunOf({ ref: session.ref, taskId: run.taskId }) : null;
	};

	const dialogs = (
		<>
			{openPeer && openPeerRun && (
				<PeerRunDialog
					run={openPeerRun}
					sessionLabel={readSessionLabel(state, openPeer.ref)}
					onClose={() => setOpenPeer(null)}
				/>
			)}
			{runSession && openRun && (
				<SubagentDialog
					run={openRun}
					isRunning={isRunRunning(runSession, openRun)}
					onClose={() => setOpenRunOf(null)}
				/>
			)}
		</>
	);

	const openAgent = (ref: string, taskId: string) => setOpenRunOf({ ref, taskId });

	return { openFor, peerRunFor, openAgent, dialogs };
};
