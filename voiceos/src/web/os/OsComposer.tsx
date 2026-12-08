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
import { type ClientMessage, MAX_TEXT_CHARS } from '../../shared/protocol.js';
import { AttachButton, AttachmentChips } from '../components/AttachmentChips.js';
import { ContextMeter } from '../components/ContextMeter.js';
import { MicIcon } from '../components/icons.js';
import { ModeChip } from '../components/ModeChip.js';
import { ModelChip } from '../components/ModelChip.js';
import type { Dispatch } from '../types.js';
import { ATTACHED_ONLY_TEXT, useAttachments } from '../use-attachments.js';
import { sendRequest } from './adapt.js';
import {
	isDictatingHere,
	liveWordsOf,
	onSent,
	placeholderOf,
	SEND_ACTION,
	sendActionLabel,
	takenAfter,
} from './composer.js';
import { useOsActions, usePane } from './os-context.js';
import { useOsClient } from './use-os.js';
import { VoiceButton } from './VoiceButton.js';

const MAX_BOX_PX = 180;

// How long a dictation that ended without this box's Send waits for the send action to say its words
// went before the words typed ahead of it come back.
const SENT_GRACE_MS = 2_000;

// How long the mic's spoken request has to open the dictation before the click path opens it instead.
export const SAY_FALLBACK_MS = 3_000;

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
	const hearing = dictation?.hearing ?? '';
	// The utterance the session server took last: it says it again as still being heard.
	const [lastTaken, setLastTaken] = useState('');
	const liveWords = dictation ? liveWordsOf(hearing, lastTaken) : '';
	// Voice the mic turned on, so it goes off again with the dictation.
	const isVoiceForMic = useRef(false);
	// Words typed before the mic, moved into the dictation: they come back unless it was sent.
	const typedAhead = useRef('');
	// Whether the send action got the dictation's words to the session, by Send or by voice.
	const isSentHere = useRef(false);
	const [ended, setEnded] = useState<{ typed: string } | null>(null);
	// The click path, waiting in case the mic's spoken request opens no dictation.
	const fallback = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearFallback = () => {
		if (fallback.current) {
			clearTimeout(fallback.current);
			fallback.current = null;
		}
	};

	useEffect(() => clearFallback, []);

	useEffect(() => {
		if (turn.phase === 'thinking') {
			setLastTaken(turn.heard.trim());
		} else {
			setLastTaken((current) => takenAfter(current, hearing));
		}
	}, [turn.phase, turn.heard, hearing]);

	// Words typed before the mic was tapped are where the dictation starts, not left behind.
	useEffect(() => {
		if (isDictating) {
			clearFallback();
			isSentHere.current = false;

			if (!dictation.capture.text && text.trim() && genui.setDictation(text.trim())) {
				typedAhead.current = text.trim();
				setText('');
			}

			return;
		}

		if (isVoiceForMic.current) {
			isVoiceForMic.current = false;
			genui.setVoice(false);
		}

		const typed = typedAhead.current;

		typedAhead.current = '';

		if (typed && !isSentHere.current) {
			setEnded({ typed });
		}
	}, [isDictating]);

	// The send action's word that the words went: the dictation's, whether it ends before or after.
	useEffect(
		() =>
			onSent((sentRef) => {
				if (sentRef === ref) {
					isSentHere.current = true;
					setEnded(null);
				}
			}),
		[ref],
	);

	// Ended with no word from the send action: unless it comes soon, the typed words come back.
	useEffect(() => {
		if (!ended) {
			return;
		}

		const timer = setTimeout(() => {
			setText((current) => current || ended.typed);
			setEnded(null);
		}, SENT_GRACE_MS);

		return () => clearTimeout(timer);
	}, [ended]);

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

	// Sent anyway, the API would refuse it and the words would be gone: they stay in the box instead.
	const isTooLong = text.trim().length > MAX_TEXT_CHARS;

	// wasHeld: a send pressed while a file uploaded. The file is in now, though the session's read
	// may not show it yet: it goes all the same.
	const send = async (wasHeld = false) => {
		const words = text.trim();
		const hasFiles = attachments.waiting.length > 0 || attachments.isUploading || wasHeld;

		if ((!words && !hasFiles) || isSending || isTooLong) {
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

	// Whether it went is the send action's to say (onSent): a refused send keeps the dictation open.
	const sendDictation = () => {
		if (dictation?.text.trim()) {
			dictation.send();
		}
	};

	// Workaround for a generative-ui bug (generative-ui/main#2): a dictation opened by a click
	// (run_action) never takes spoken words — each utterance ends as an empty model_request turn and a
	// spoken "send" does nothing — while one opened by a request in words does. So the mic says the send
	// action's own label, and clicks only when that opened nothing. Goes once gen-ui fixes it: back to
	// pane.run(SEND_ACTION) alone.
	const startDictation = () => {
		clearFallback();

		if (genui.say(sendActionLabel(title), 'click')) {
			fallback.current = setTimeout(() => {
				fallback.current = null;
				pane.run(SEND_ACTION);
			}, SAY_FALLBACK_MS);
		} else {
			pane.run(SEND_ACTION);
		}

		// Speech needs voice: the mic turns it on along with opening the box, and off when it ends.
		if (voice.status === 'off' || voice.status === 'error') {
			isVoiceForMic.current = true;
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
	const isOnline = connection === 'open';

	return (
		<div className="os-composer-wrap">
			<AttachmentChips attachments={attachments} />
			{dictation && (
				<div className="os-dictation" role="status">
					<span className="os-dictation-dot" aria-hidden="true" />
					<span className="os-dictation-label">{dictation.capture.label}</span>
					<span className="os-dictation-hint">say “send”, “undo that” or “cancel”</span>
					{/* Offline, a cancel never reaches the session server: it and Send wait for it. */}
					<button
						type="button"
						className="os-dictation-cancel"
						disabled={!isOnline}
						onClick={dictation.cancel}
					>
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
						placeholder={placeholderOf({ title, isPhone, isDictating, canDictate: isOnline })}
						onChange={(event) =>
							dictation ? dictation.edit(event.target.value) : setText(event.target.value)
						}
						onBlur={dictation?.commit}
						onKeyDown={onKeyDown}
					/>
					{/* Read out once an utterance is taken, never word by word as it is heard. */}
					{liveWords && (
						<span className="os-hearing" aria-hidden="true">
							{liveWords}…
						</span>
					)}
					{dictation && (
						<span className="sr-only" aria-live="polite">
							{lastTaken}
						</span>
					)}
				</label>
				{!isPhone && chips}
				{isHeld && <span className="c-dim os-held">sending once uploaded…</span>}
				{isTooLong && !dictation && (
					<span className="too-long" role="alert">
						Too long to send: {text.trim().length.toLocaleString('en')} of{' '}
						{MAX_TEXT_CHARS.toLocaleString('en')} characters
					</span>
				)}
				<AttachButton attachments={attachments} />
				{/* Tapped again it stops, as "stop dictating" does: the text goes with it. */}
				<button
					type="button"
					className={`os-icon-btn os-mic${dictation ? ' is-capturing' : ''}`}
					aria-pressed={isDictating}
					aria-label={isDictating ? 'Stop dictating' : 'Dictate word for word'}
					title={isDictating ? 'Stop dictating: drops the text' : 'Dictate word for word'}
					disabled={!isOnline}
					onClick={() => (dictation ? dictation.cancel() : startDictation())}
				>
					<MicIcon />
				</button>
				{/* The box keeps focus on a press: a blur would commit a typed edit, which empties the box
				    until the server answers, and the click would then land on a disabled Send. */}
				<button
					type="button"
					className="btn primary os-send"
					aria-label="Send"
					disabled={
						dictation ? hasNothing || !isOnline : isSending || isHeld || hasNothing || isTooLong
					}
					onMouseDown={(event) => event.preventDefault()}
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
