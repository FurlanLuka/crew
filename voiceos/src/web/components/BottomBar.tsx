// The bar, docked across the bottom: what the session on screen waits on (its question, plan,
// permission, confirm or a call auto mode blocked), the files waiting for the next words, then the
// box with its mic.
import type { Action, ClientMessage, State } from '../../shared/protocol.js';
import { readLabel } from '../../state/helpers.js';
import { readScreenAsk, readScreenDenial } from '../screen-asks.js';
import type { Dictation } from '../use-dictation.js';
import type { Draft } from '../use-drafts.js';
import { useAttachments } from '../use-attachments.js';
import { AskDock } from './AskDock.js';
import { AttachmentChips } from './AttachmentChips.js';
import { DenialSheet } from './DenialSheet.js';
import { Composer } from './Composer.js';

interface BottomBarProps {
	state: State;
	dictation: Dictation;
	box: Draft;
	send: (message: ClientMessage) => void;
}

export const BottomBar = ({ state, dictation, box, send }: BottomBarProps) => {
	const viewed = state.view.kind === 'session' ? state.sessions[state.view.ref] : undefined;
	const viewedRef = viewed?.ref ?? null;
	const attachments = useAttachments({
		sessionRef: viewedRef,
		waiting: viewedRef ? (state.attachments[viewedRef] ?? []) : [],
		remove: (id) => {
			if (viewedRef) {
				send({ type: 'action', action: { type: 'attachment_removed', ref: viewedRef, id } });
			}
		},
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
					box={box}
					attachments={attachments}
					send={send}
				/>
			</div>
		</footer>
	);
};
