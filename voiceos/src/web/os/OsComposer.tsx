// The message box of a session in Chat: voice (the session's, for the whole tab), the words,
// the page's own mode, model and context chips and its files, dictation and send. Typed words go
// straight to the session as a chat API action; files go up through the page's /api/attach. The mic
// opens the session's dictation of the pane's send action, and with voice on so does its start word
// "dictation" said alone or leading. Said without it, words that are no other request go straight to
// the session (rules/direct.ts); any that could not go are put in this box. While a dictation runs the
// box is its field, the session server holds the text, everything said is text, and "send", "cancel"
// and "undo that" said alone or last after a pause are its commands. Without Soniox's key there is no
// mic. "/" opens the commands menu (SlashMenu.tsx); while dictating a "/" is only text.
import { useDictation, useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import type { ApiSession } from '../../api/schema.js';
import { MAX_DICTATION_CHARS } from '../../shared/os-protocol.js';
import { type PageAction, MAX_TEXT_CHARS } from '../../shared/protocol.js';
import { AttachButton, AttachmentChips } from '../components/AttachmentChips.js';
import { ContextMeter } from '../components/ContextMeter.js';
import { MicIcon } from '../components/icons.js';
import { ModeChip } from '../components/ModeChip.js';
import { ModelChip } from '../components/ModelChip.js';
import type { Dispatch } from '../types.js';
import { isTouchFirst } from '../small-screen.js';
import { useSlashCommands } from '../use-slash-commands.js';
import { ATTACHED_ONLY_TEXT, useAttachments } from '../use-attachments.js';
import { sendRequest } from './adapt.js';
import {
	drafts,
	isDictatingHere,
	liveWordsOf,
	noteOnItsWay,
	onBox,
	onSent,
	openDraft,
	placeholderOf,
	SEND_ACTION,
	takenAfter,
	takesSpeech,
	takeFocusFor,
	withWords,
} from './composer.js';
import { useOsActions, usePane } from './os-context.js';
import { SlashMenu, SlashSaid } from './SlashMenu.js';
import { useOsClient } from './use-os.js';
import { VoiceButton } from './VoiceButton.js';
import { VoiceOffLine } from './VoiceOffLine.js';

const MAX_BOX_PX = 180;

// How long a dictation that ended without this box's Send waits for the send action to say its words
// went before the words typed ahead of it come back.
const SENT_GRACE_MS = 2_000;

interface OsComposerProps {
	session: ApiSession;
	// What the card calls it: a task by its title.
	title: string;
	dispatch: Dispatch;
}

export const OsComposer = ({ session, title, dispatch }: OsComposerProps) => {
	const client = useOsClient();
	const { act, toast, isSmall, canDictate } = useOsActions();
	const pane = usePane();
	const workspace = useSessionClient();
	const { voice, connection, turn, view } = useWorkspace();
	const found = useDictation();
	const dictation = found && isDictatingHere(found.capture, pane.id) ? found : null;
	const ref = session.ref;
	const [text, setText] = useState(() => openDraft(session));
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

	// The page's one way out for a command it runs itself, and for ContextMeter's /compact and /clear. A
	// debug note is about the session on this card.
	const sendAction = (action: PageAction) =>
		dispatch(action.type === 'save_debug_note' ? { ...action, ref } : action);

	const isDictating = dictation !== null;
	const slash = useSlashCommands({
		commands: session.commands,
		sessionRef: ref,
		text: isDictating ? '' : text,
		setText,
		send: sendAction,
	});
	const hearing = dictation?.hearing ?? '';
	// The utterance crew's server took last: it says it again as still being heard.
	const [lastTaken, setLastTaken] = useState('');
	const liveWords = dictation ? liveWordsOf(hearing, lastTaken) : '';
	// Voice the mic turned on, so it goes off again with the dictation.
	const isVoiceForMic = useRef(false);
	// Words typed before the mic, moved into the dictation: they come back unless it was sent.
	const typedAhead = useRef('');
	// Whether the dictation has shown them yet.
	const isTypedTaken = useRef(false);
	// An edit over the dictation's limit, which crew's server never got: it outlives a send said aloud.
	const unsentEdit = useRef('');
	// The dictation's text as last shown: a send that starts with it is its own.
	const dictated = useRef('');
	// Whether the send action got the dictation's words to the session, by Send or by voice.
	const isSentHere = useRef(false);
	const [ended, setEnded] = useState<{ typed: string } | null>(null);

	useEffect(() => {
		if (turn.phase === 'thinking') {
			setLastTaken(turn.heard.trim());
		} else {
			setLastTaken((current) => takenAfter(current, hearing));
		}
	}, [turn.phase, turn.heard, hearing]);

	useEffect(() => {
		if (dictation) {
			dictated.current = dictation.text;
			isTypedTaken.current ||= dictation.capture.text.startsWith(typedAhead.current);
			unsentEdit.current = dictation.isTooLong ? dictation.text : '';
		}
	}, [dictation?.isTooLong, dictation?.text]);

	// Words typed before the mic was tapped are where the dictation starts, not left behind.
	useEffect(() => {
		if (isDictating) {
			isSentHere.current = false;

			if (!dictation.capture.text && text.trim() && workspace.setDictation(text.trim())) {
				typedAhead.current = text.trim();
				isTypedTaken.current = false;
				setText('');
			}

			return;
		}

		if (isVoiceForMic.current) {
			isVoiceForMic.current = false;
			workspace.setVoice(false);
		}

		if (unsentEdit.current) {
			const edit = unsentEdit.current;

			setText((current) => withWords(current, edit));
			unsentEdit.current = '';
			typedAhead.current = '';

			return;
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
			onSent((sentRef, words) => {
				// Words said straight to the session are not the dictation's
				const own = [dictated.current.trim(), typedAhead.current].filter(Boolean);

				if (sentRef === ref && own.some((each) => words.startsWith(each))) {
					isSentHere.current = true;
					setEnded(null);
				}
			}),
		[ref],
	);

	// Said to this session and not taken: here to send again, never into a dictation.
	// A row that asks this session puts its sentence here, to finish and send.
	useEffect(
		() =>
			onBox(ref, {
				keep: (words) => setText((current) => withWords(current, words)),
				fill: (next, isFocused) => {
					setText(next);

					if (isFocused) {
						boxRef.current?.focus();
					}
				},
			}),
		[ref],
	);

	useEffect(() => {
		if (takeFocusFor(ref)) {
			boxRef.current?.focus();
		}
	}, [ref]);

	// Ended with no word from the send action: unless it comes soon, the typed words come back.
	useEffect(() => {
		if (!ended) {
			return;
		}

		const timer = setTimeout(() => {
			setText((current) => (current ? withWords(ended.typed, current) : ended.typed));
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

		if (slash.runTyped(words)) {
			setText('');

			return;
		}

		if (attachments.isUploading) {
			setIsHeld(true);

			return;
		}

		setIsSending(true);
		const settle = noteOnItsWay(ref, text);
		const result = await act(sendRequest(ref, words || ATTACHED_ONLY_TEXT));

		settle();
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
			cancelDictation();

			return;
		}

		if (!dictation && slash.handleKey(event)) {
			return;
		}

		// A phone's keyboard has no Shift+Enter: there Enter is a new line, and Send sends.
		const isNewLine = event.shiftKey || (isSmall && isTouchFirst());

		if (event.key === 'Enter' && !isNewLine && !event.nativeEvent.isComposing) {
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
		if (dictation?.text.trim() && !dictation.isTooLong) {
			dictation.send();
		}
	};

	const cancelDictation = () => {
		unsentEdit.current = '';
		dictation?.cancel();
	};

	// The mic tapped again: done speaking, with every word shown kept in the box to read over.
	const keepDictation = () => {
		// Words typed before the mic start the dictation, once crew's server has them
		const typed = isTypedTaken.current ? '' : typedAhead.current;
		const words = [typed, dictation?.text.trim(), liveWords].filter(Boolean).join(' ');

		cancelDictation();
		typedAhead.current = '';

		if (words) {
			setText((current) => withWords(current, words));
		}
	};

	// Speech needs voice: the mic turns it on along with opening the box, and off when it ends.
	const startDictation = () => {
		if (text.trim().length > MAX_DICTATION_CHARS) {
			toast(
				`Too long to add to by voice: a dictation holds ${MAX_DICTATION_CHARS.toLocaleString('en')} characters`,
				'needs',
			);

			return;
		}

		pane.run(SEND_ACTION);

		if (voice.status === 'off' || voice.status === 'error') {
			isVoiceForMic.current = true;
			workspace.setVoice(true, { isForDictation: true });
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
					send={sendAction}
					shows="percent"
					{...(isSmall ? { suffix: 'context' } : {})}
				/>
			)}
		</>
	);
	const hasNothing = dictation
		? !dictation.text.trim()
		: !text.trim() && attachments.waiting.length === 0 && !attachments.isUploading;
	const isOnline = connection === 'open';
	// What is over its limit, and that limit: a dictation holds less than a message.
	const tooLong = dictation
		? dictation.isTooLong && { length: dictation.text.trim().length, max: MAX_DICTATION_CHARS }
		: isTooLong && { length: text.trim().length, max: MAX_TEXT_CHARS };

	return (
		<div className="os-composer-wrap">
			{slash.entries.length > 0 ? (
				<SlashMenu slash={slash} onPicked={() => boxRef.current?.focus()} />
			) : (
				<SlashSaid slash={slash} />
			)}
			<VoiceOffLine />
			<AttachmentChips attachments={attachments} />
			{dictation && (
				<div className="os-dictation" role="status">
					<span className="os-dictation-dot" aria-hidden="true" />
					{/* The send action's label is for voice (SEND_LABEL): the box says whom the words go to. */}
					<span className="os-dictation-label">Send a message to {title}</span>
					<span className="os-dictation-hint">end with “send”, or say “undo that” or “cancel”</span>
					{/* Offline, a cancel never reaches crew's server: it and Send wait for it. */}
					<button
						type="button"
						className="os-dictation-cancel"
						disabled={!isOnline}
						onClick={cancelDictation}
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
						placeholder={placeholderOf({
							title,
							isSmall,
							isDictating,
							canDictate: isOnline && canDictate,
							isListening: voice.status === 'on',
							isPaused: view?.isPaused === true,
							isDirect: takesSpeech(session),
						})}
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
				{!isSmall && chips}
				{isHeld && <span className="c-dim os-held">sending once uploaded…</span>}
				{tooLong && (
					<span className="too-long" role="alert">
						Too long to send: {tooLong.length.toLocaleString('en')} of{' '}
						{tooLong.max.toLocaleString('en')} characters
					</span>
				)}
				<AttachButton attachments={attachments} />
				{(canDictate || dictation) && (
					<button
						type="button"
						className={`os-icon-btn os-mic${dictation ? ' is-capturing' : ''}`}
						aria-pressed={isDictating}
						aria-label={isDictating ? 'Stop dictating' : 'Dictate word for word'}
						title={
							isDictating ? 'Stop dictating: keeps the text in the box' : 'Dictate word for word'
						}
						disabled={!isOnline}
						onClick={() => (dictation ? keepDictation() : startDictation())}
					>
						<MicIcon />
					</button>
				)}
				{/* The box keeps focus on a press, for the next message. */}
				<button
					type="button"
					className="btn primary os-send"
					aria-label="Send"
					disabled={
						dictation
							? hasNothing || !isOnline || dictation.isTooLong
							: isSending || isHeld || hasNothing || isTooLong
					}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => (dictation ? sendDictation() : void send())}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M12 19V5M6 11l6-6 6 6" />
					</svg>
				</button>
			</div>
			{isSmall && <div className="os-chips">{chips}</div>}
		</div>
	);
};
