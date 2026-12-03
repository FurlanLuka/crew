// The message box of a session in the Voice OS tab: voice (generative-ui's, for the whole tab), the words,
// the page's own mode, model and context chips and its files, dictation and send. Typed words go
// straight to the session as a chat API action; files go up through the page's /api/attach. The mic
// opens generative-ui's dictation of the pane's send action: while it runs the box is its field, the
// session server holds the text, and "send", "cancel" and "undo that" said alone are its commands.
import {
	useDictation,
	useSessionClient,
	useWorkspace,
} from '@furlanluka/gen-ui-react/use-workspace';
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
import { sendRequest } from './adapt.js';
import { isDictatingHere, liveWordsOf, placeholderOf, SEND_ACTION } from './composer.js';
import { useOsActions, usePane } from './os-context.js';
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
	const pane = usePane();
	const genui = useSessionClient();
	const { voice, connection, turn } = useWorkspace();
	const found = useDictation();
	const dictation = found && isDictatingHere(found.capture, pane.id) ? found : null;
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

	const isDictating = dictation !== null;
	// The utterance the session server took last: it says it again as still being heard.
	const [lastTaken, setLastTaken] = useState('');
	const liveWords = dictation ? liveWordsOf(dictation.hearing, lastTaken) : '';

	useEffect(() => {
		if (turn.phase === 'thinking') {
			setLastTaken(turn.heard.trim());
		}
	}, [turn.phase, turn.heard]);

	// Words typed before the mic was tapped are where the dictation starts, not left behind.
	useEffect(() => {
		if (isDictating && !dictation.capture.text && text.trim() && genui.setDictation(text.trim())) {
			setText('');
		}
	}, [isDictating]);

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
	}, [text, dictation?.text]);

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
		const result = await act(sendRequest(ref, words || ATTACHED_ONLY_TEXT));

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
		if (dictation && event.key === 'Escape') {
			event.preventDefault();
			dictation.cancel();

			return;
		}

		if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !isPhone) {
			event.preventDefault();

			if (dictation) {
				sendDictation();
			} else {
				void send();
			}
		}
	};

	const sendDictation = () => {
		if (dictation?.text.trim()) {
			dictation.send();
		}
	};

	// Speech needs voice: the mic turns it on along with opening the box.
	const startDictation = () => {
		pane.run(SEND_ACTION);

		if (voice.status === 'off' || voice.status === 'error') {
			genui.setVoice(true);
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
	const hasNothing = dictation
		? !dictation.text.trim()
		: !text.trim() && attachments.waiting.length === 0 && !attachments.isUploading;

	return (
		<div className="os-composer-wrap">
			<AttachmentChips attachments={attachments} />
			{dictation && (
				<div className="os-dictation" role="status">
					<span className="os-dictation-dot" aria-hidden="true" />
					<span className="os-dictation-label">{dictation.capture.label}</span>
					<span className="os-dictation-hint">say “send”, “undo that” or “cancel”</span>
					<button type="button" className="os-dictation-cancel" onClick={dictation.cancel}>
						Cancel
					</button>
				</div>
			)}
			<div className="os-composer">
				<VoiceButton />
				<label className="os-box">
					<span className="sr-only">Message to {title}</span>
					<textarea
						ref={boxRef}
						rows={1}
						value={dictation ? dictation.text : text}
						placeholder={placeholderOf({ title, isPhone, isDictating })}
						onChange={(event) =>
							dictation ? dictation.edit(event.target.value) : setText(event.target.value)
						}
						onBlur={dictation?.commit}
						onKeyDown={onKeyDown}
					/>
					{liveWords && (
						<span className="os-hearing" aria-live="polite">
							{liveWords}…
						</span>
					)}
				</label>
				{!isPhone && chips}
				{isHeld && <span className="c-dim os-held">sending once uploaded…</span>}
				<AttachButton attachments={attachments} />
				{/* Tapped again it stops, as "stop dictating" does: the text goes with it. */}
				<button
					type="button"
					className={`os-icon-btn os-mic${dictation ? ' is-capturing' : ''}`}
					aria-pressed={isDictating}
					aria-label={isDictating ? 'Stop dictating' : 'Dictate word for word'}
					title={isDictating ? 'Stop dictating: drops the text' : 'Dictate word for word'}
					disabled={connection !== 'open'}
					onClick={() => (dictation ? dictation.cancel() : startDictation())}
				>
					<MicIcon />
				</button>
				<button
					type="button"
					className="btn primary os-send"
					aria-label="Send"
					disabled={dictation ? hasNothing : isSending || isHeld || hasNothing}
					onClick={() => (dictation ? sendDictation() : void send())}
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
