// The message box of a session in the Voice OS tab: voice (coming with generative-ui), the words,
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
			<ModeChip
				mode={session.mode}
				canChoose={session.kind !== 'setup'}
				onPick={(mode) => dispatch({ type: 'set_mode', ref, mode, by: 'page' })}
			/>
			<ModelChip
				model={session.model}
				models={session.models}
				windowTokens={session.context?.max ?? null}
				onPick={(model) => dispatch({ type: 'set_model', ref, model })}
			/>
			{session.context && (
				<ContextMeter sessionRef={ref} context={session.context} send={sendMessage} />
			)}
		</>
	);
	const hasNothing = !text.trim() && attachments.waiting.length === 0 && !attachments.isUploading;

	return (
		<div className="os-composer-wrap">
			<AttachmentChips attachments={attachments} />
			<div className="os-composer">
				<button
					type="button"
					className="os-voice"
					disabled
					aria-label="Talk to Voice OS (coming soon)"
					title="Voice is coming soon"
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2" />
					</svg>
				</button>
				<label className="os-box">
					<span className="sr-only">Message to {title}</span>
					<textarea
						ref={boxRef}
						rows={1}
						value={text}
						placeholder={isPhone ? 'Message' : `Message ${title} · Enter sends`}
						onChange={(event) => setText(event.target.value)}
						onKeyDown={onKeyDown}
					/>
				</label>
				{!isPhone && chips}
				{isHeld && <span className="c-dim os-held">sending once uploaded…</span>}
				<AttachButton attachments={attachments} />
				{/* Dictation runs over the page's WebSocket, which this tab never opens: it arrives with voice. */}
				<button
					type="button"
					className="os-icon-btn"
					disabled
					aria-label="Dictate (coming with voice)"
					title="Dictation comes with voice"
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
