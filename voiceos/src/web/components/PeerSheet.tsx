// Another session's request waiting on the developer: a secret it wants copied into a private file.
import type { PendingAsk } from '../../shared/protocol.js';
import type { Dispatch } from '../types.js';
import { SAY } from '../prompts.js';
import { LockIcon } from './icons.js';
import { SessionBadge } from './PeerCard.js';
import { Sheet, SheetFoot } from './PromptSheet.js';

type PeerAsk = Extract<PendingAsk, { kind: 'secret' }>;

interface PeerSheetProps {
	ask: PeerAsk;
	dispatch: Dispatch;
}

export const PeerSheet = ({ ask, dispatch }: PeerSheetProps) => {
	const answer = (isApproved: boolean) =>
		dispatch({ type: 'answer_peer', askId: ask.id, isApproved });

	return (
		<Sheet
			kind="peer"
			label="request from another session"
			tone="amber"
			title={
				<>
					<LockIcon /> <SessionBadge label={ask.fromLabel} /> wants a copy of{' '}
					<SessionBadge label={ask.toLabel} />
					’s <code>{ask.what}</code>
				</>
			}
			reason={`It goes into a private file only ${ask.fromLabel} can read. Neither session sees the value.`}
		>
			<SheetFoot sessionRef={ask.ref} say={SAY.peer}>
				<button type="button" className="btn deny" onClick={() => answer(false)}>
					No
				</button>
				<button type="button" className="btn primary" onClick={() => answer(true)}>
					Allow
				</button>
			</SheetFoot>
		</Sheet>
	);
};
