// What opens from a session's stream and its sidebar: a sub-agent's transcript, an asked copy's
// steps. The desktop and the phone draw the same dialogs.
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

export interface SessionDialogs {
	openTask: (taskId: string) => void;
	openPeer: (open: PeerOpen) => void;
	// What clicking a stream item opens, if anything.
	openFor: (item: StreamItem) => (() => void) | null;
	peerRunFor: (item: StreamItem) => PeerRun | null;
	dialogs: ReactNode;
}

export const useSessionDialogs = (session: Session, state: State): SessionDialogs => {
	const [openTaskId, setOpenTaskId] = useState<string | null>(null);
	const openRun = session.subagentRuns.find((run) => run.taskId === openTaskId) ?? null;
	// A copy's steps: this session's own (another session asked it) or the asked session's (it asked).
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

		return run ? () => setOpenTaskId(run.taskId) : null;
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
			{openRun && (
				<SubagentDialog
					run={openRun}
					isRunning={isRunRunning(session, openRun)}
					onClose={() => setOpenTaskId(null)}
				/>
			)}
		</>
	);

	return { openTask: setOpenTaskId, openPeer: setOpenPeer, openFor, peerRunFor, dialogs };
};
