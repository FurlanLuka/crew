// The message box of a session in the Voice OS tab: voice (generative-ui's, for the whole tab), the words,
// the page's own mode, model and context chips and its files, dictation (coming with voice) and
// send. Files go up through the page's /api/attach; every other change is a chat API action, and
// what the session takes shows when its read comes back.
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import type { ApiSession } from '../../api/schema.js';
import type { ClientMessage } from '../../shared/protocol.js';
import { AttachButton, AttachmentChips } from '../components/AttachmentChips.js';
import { ContextMeter } from '../components/ContextMeter.js';
import { MicIcon } from '../components/icons.js';
import { ModeChip } from '../components/ModeChip.js';
import { ModelChip } from '../components/ModelChip.js';
import type { Dispatch } from '../types.js';
import { ATTACHED_ONLY_TEXT, useAttachments } from '../use-attachments.js';
import { sessionPath } from './adapt.js';
import { useOsActions } from './os-context.js';
import { useOsClient } from './use-os.js';
import { VoiceButton } from './VoiceButton.js';

const MAX_BOX_PX = 180;

interface OsComposerProps {
	session: ApiSession;
	// What the card calls it: a task by its title.
	title: string;
	dispatch: Dispatch;
}

// Typed words per session, kept while the tab is open: going to another card and back keeps them.
const drafts = new Map<string, string>();

export const OsComposer = ({ session, title, dispatch }: OsComposerProps) => {
	const client = useOsClient();
	const { act, toast, isPhone } = useOsActions();
	const ref = session.ref;
	const [text, setText] = useState(() => drafts.get(ref) ?? '');
	const [isSending, setIsSending] = useState(false);
	// Send pressed while a file still uploads: sent once it is in, so the words take it along.
	const [isHeld, setIsHeld] = useState(false);
	const boxRef = useRef<HTMLTextAreaElement | null>(null);
	const attachments = useAttachments({
		sessionRef: ref,
		waiting: session.attachments,
		remove: (id) => dispatch({ type: 'attachment_removed', ref, id }),
		upload: client.upload,
	});

	useEffect(() => {
		if (text) {
			drafts.set(ref, text);
		} else {
			drafts.delete(ref);
		}
	}, [ref, text]);

	// The box grows with its words, up to a few lines, then scrolls.
	useEffect(() => {
		const box = boxRef.current;

		if (box) {
			box.style.height = 'auto';
			box.style.height = `${Math.min(box.scrollHeight, MAX_BOX_PX)}px`;
		}
	}, [text]);

	// wasHeld: a send pressed while a file uploaded. The file is in now, though the session's read
	// may not show it yet: it goes all the same.
	const send = async (wasHeld = false) => {
		const words = text.trim();
		const hasFiles = attachments.waiting.length > 0 || attachments.isUploading || wasHeld;

		if ((!words && !hasFiles) || isSending) {
			return;
		}

		if (attachments.isUploading) {
			setIsHeld(true);

			return;
		}

		setIsSending(true);
		const result = await act({
			method: 'POST',
			path: `${sessionPath(ref)}/send`,
			body: { text: words || ATTACHED_ONLY_TEXT },
		});

		setIsSending(false);

		if (result.ok) {
			// Words typed while it was on its way stay: only what was sent leaves the box.
			setText((current) => (current === text ? '' : current));

			if (result.isQueued) {
				toast(`Queued: it goes to ${title} once it can take it`, 'running');
			}
		}
	};

	useEffect(() => {
		if (isHeld && !attachments.isUploading) {
			setIsHeld(false);
			void send(true);
		}
	}, [isHeld, attachments.isUploading]);

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !isPhone) {
			event.preventDefault();
			void send();
		}
	};

	// ContextMeter speaks the page's ClientMessage: its /compact and /clear go as words.
	const sendMessage = (message: ClientMessage) => {
		if (message.type === 'action') {
			dispatch(message.action);
		}
	};

	const chips = (
		<>
			<ModelChip
				model={session.model}
				models={session.models}
				windowTokens={session.context?.max ?? null}
				onPick={(model) => dispatch({ type: 'set_model', ref, model })}
			/>
			<ModeChip
				mode={session.mode}
				canChoose={session.kind !== 'setup'}
				onPick={(mode) => dispatch({ type: 'set_mode', ref, mode, by: 'page' })}
			/>
			{session.context && (
				<ContextMeter
					sessionRef={ref}
					context={session.context}
					send={sendMessage}
					shows="percent"
					{...(isPhone ? { suffix: 'context' } : {})}
				/>
			)}
		</>
	);
	const hasNothing = !text.trim() && attachments.waiting.length === 0 && !attachments.isUploading;

	return (
		<div className="os-composer-wrap">
			<AttachmentChips attachments={attachments} />
			<div className="os-composer">
				<VoiceButton />
				<label className="os-box">
					<span className="sr-only">Message to {title}</span>
					<textarea
						ref={boxRef}
						rows={1}
						value={text}
						placeholder={
							isPhone
								? 'Message, or tap the mic'
								: // The board adds "· the mic dictates word for word" once dictation works here.
									`Message ${title} · Enter sends`
						}
						onChange={(event) => setText(event.target.value)}
						onKeyDown={onKeyDown}
					/>
				</label>
				{!isPhone && chips}
				{isHeld && <span className="c-dim os-held">sending once uploaded…</span>}
				<AttachButton attachments={attachments} />
				{/* Dictation runs over the page's WebSocket, which this tab never opens, and generative-ui has
				none: words said go to Voice OS, not into the box. */}
				<button
					type="button"
					className="os-icon-btn"
					disabled
					aria-label="Dictate (not in this tab)"
					title="Dictation is not in this tab: say it to Voice OS, or use Chat"
				>
					<MicIcon />
				</button>
				<button
					type="button"
					className="btn primary os-send"
					aria-label="Send"
					disabled={isSending || isHeld || hasNothing}
					onClick={() => void send()}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M12 19V5M6 11l6-6 6 6" />
					</svg>
				</button>
			</div>
			{isPhone && <div className="os-chips">{chips}</div>}
		</div>
	);
};
