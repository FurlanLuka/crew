// The bar, docked across the bottom: what the session on screen waits on (its question, plan,
// permission, confirm or a call auto mode blocked), the files waiting for the next words, then the
// box with its mic.
import type { Action, ClientMessage, State } from '../../shared/protocol.js';
import { readLabel } from '../../state/helpers.js';
import { readScreenAsk, readScreenDenial } from '../screen-asks.js';
import type { KeptDictation } from '../use-connection.js';
import type { Dictation } from '../use-dictation.js';
import { useAttachments } from '../use-attachments.js';
import { AskDock } from './AskDock.js';
import { AttachmentChips } from './AttachmentChips.js';
import { DenialSheet } from './DenialSheet.js';
import { Composer } from './Composer.js';

interface BottomBarProps {
	state: State;
	dictation: Dictation;
	keptDictation: KeptDictation | null;
	send: (message: ClientMessage) => void;
}

export const BottomBar = ({ state, dictation, keptDictation, send }: BottomBarProps) => {
	const viewed = state.view.kind === 'session' ? state.sessions[state.view.ref] : undefined;
	const attachments = useAttachments({
		state,
		sessionRef: viewed?.ref ?? null,
		send,
	});
	const ask = readScreenAsk(state);
	const denial = readScreenDenial(state);
	const dispatch = (action: Action) => send({ type: 'action', action });

	return (
		<footer className="vo-bar">
			{denial && (
				<DenialSheet denial={denial} label={readLabel(state, denial.ref)} dispatch={dispatch} />
			)}
			{ask && <AskDock ask={ask} label={readLabel(state, ask.ref)} dispatch={dispatch} />}
			<AttachmentChips attachments={attachments} />
			<div className="vo-composer">
				<Composer
					state={state}
					dictation={dictation}
					keptDictation={keptDictation}
					attachments={attachments}
					send={send}
				/>
			</div>
		</footer>
	);
};
