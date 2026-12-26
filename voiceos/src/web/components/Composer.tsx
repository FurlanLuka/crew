// The box in the bar: typed words for the session on screen, and the mic. A dictation shows its live
// words after what is typed and, once Done, leaves its words in the box, verbatim, to send from there.
import {
	type FormEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import { canRun } from '../../shared/active.js';
import { isTaskRef } from '../../shared/machine-ref.js';
import { readSessionLabel } from '../../shared/machines.js';
import { MAX_TEXT_CHARS, type ClientMessage, type State } from '../../shared/protocol.js';
import { readBlockedHint } from '../box-hint.js';
import { appendDictation, formatElapsed, readDictatingField } from '../dictation.js';
import { AttachButton } from './AttachmentChips.js';
import { SlashMenu } from './SlashMenu.js';
import { ModeChip, readModeChipProps } from './ModeChip.js';
import { ModelChip, readModelChipProps } from './ModelChip.js';
import { ContextMeter } from './ContextMeter.js';
import { QueueChip } from './QueueChip.js';
import { holdsTypedWords } from '../../state/asks.js';
import { readScreenRef } from '../../state/helpers.js';
import { useSlashCommands } from '../use-slash-commands.js';
import { ATTACHED_ONLY_TEXT, type Attachments } from '../use-attachments.js';
import type { Dictation } from '../use-dictation.js';
import type { Draft } from '../use-drafts.js';
import { MicIcon } from './icons.js';

interface ComposerProps {
	state: State;
	dictation: Dictation;
	// Held above the box, per screen: what is typed for one session stays with it.
	box: Draft;
	attachments: Attachments;
	send: (message: ClientMessage) => void;
}

// The session on screen when it cannot run: nothing to type to, only to activate. A task runs
// whenever its workstream is known, active or not.
const readInactiveScreen = (state: State): string | null => {
	const ref = state.view.kind === 'session' ? state.view.ref : null;

	// A task is never activated: one whose workstream is gone has nothing to offer here.
	return ref && state.sessions[ref] && !isTaskRef(ref) && !canRun(state, ref) ? ref : null;
};

const useElapsed = (since: number | null): number => {
	const [now, setNow] = useState(Date.now());

	useEffect(() => {
		if (since === null) {
			return;
		}

		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);

		return () => clearInterval(timer);
	}, [since]);

	return since === null ? 0 : now - since;
};

interface MicButtonProps {
	dictation: Dictation;
}

// One click starts a dictation; without a Soniox key there is nothing to send the words to.
const MicButton = ({ dictation }: MicButtonProps) => {
	if (!dictation.isAvailable) {
		return (
			<button
				type="button"
				className="composer-mic"
				disabled
				aria-label="Dictation needs a Soniox key"
				title="Dictation needs a Soniox key: add it in Settings"
			>
				<MicIcon />
			</button>
		);
	}

	return (
		<button
			type="button"
			className={`composer-mic ${dictation.micStatus === 'denied' ? 'off' : ''}`}
			aria-label="Dictate"
			title="Dictate: your words land in the box, to send from there"
			onClick={() => void dictation.start()}
		>
			<MicIcon />
		</button>
	);
};

export const Composer = ({ state, dictation, box, attachments, send }: ComposerProps) => {
	const { draft, setDraft } = box;
	// Enter pressed while a file still uploads: sent once it is in, so the words take it along. Kept
	// with the screen it was pressed on: another screen's box never sends on its behalf.
	const [heldFor, setHeldFor] = useState<string | null>(null);
	const isHeld = heldFor === box.screen;
	const fieldRef = useRef<HTMLTextAreaElement | null>(null);
	const doneRef = useRef<HTMLButtonElement | null>(null);
	const { isDictating, liveWords } = dictation;
	const elapsedMs = useElapsed(dictation.startedAt);
	const onScreen = readScreenRef(state);
	const screenRef = onScreen && state.sessions[onScreen] ? onScreen : null;
	const screenContext = screenRef ? (state.sessions[screenRef]?.context ?? null) : null;
	const viewed = state.view.kind === 'session' ? state.sessions[state.view.ref] : undefined;
	// Keyed by session: an open list never carries over to another session's queue.
	const queueChip =
		viewed && viewed.queue.length > 0 ? (
			<QueueChip
				key={viewed.ref}
				session={viewed}
				dispatch={(action) => send({ type: 'action', action })}
			/>
		) : null;
	const slash = useSlashCommands({
		commands: (screenRef && state.sessions[screenRef]?.commands) || [],
		sessionRef: screenRef,
		text: draft,
		setText: setDraft,
		send,
	});

	const { kept, takeKept } = dictation;

	// Taken once: a box mounted later (back from Home) never gets the same words again.
	useEffect(() => {
		if (kept) {
			takeKept();
			setDraft((typed) => appendDictation(typed, kept.text));
			fieldRef.current?.focus();
		}
	}, [kept, takeKept, setDraft]);

	// The mic that was clicked goes away with the dictation: Done takes the focus, so the keyboard
	// stays in the box and Esc reaches the dictation rather than the page.
	useEffect(() => {
		if (isDictating) {
			doneRef.current?.focus();
		}
	}, [isDictating]);

	const draftChars = draft.trim().length;
	// Sent anyway, the gateway refused it and the words were gone: they stay in the field instead.
	const isTooLong = draftChars > MAX_TEXT_CHARS;

	const hasFiles = attachments.waiting.length > 0 || attachments.isUploading;
	const isAskOpen = screenRef !== null && holdsTypedWords(state, screenRef, draft);
	const blockedHint = readBlockedHint({
		draft,
		hasFiles,
		hasSession: screenRef !== null,
		isAskOpen,
	});

	const submitDraft = () => {
		if ((!draft.trim() && !hasFiles) || isTooLong || isDictating) {
			return;
		}

		if (slash.runTyped(draft)) {
			setDraft('');

			return;
		}

		// Off a session, or while it waits on its buttons, the words stay in the box.
		if (!screenRef || isAskOpen) {
			return;
		}

		if (attachments.isUploading) {
			setHeldFor(box.screen);

			return;
		}

		send({ type: 'utterance', text: draft.trim() || ATTACHED_ONLY_TEXT });
		setDraft('');
	};

	// Another screen came up while it waited: the hold is let go, its words stay in that screen's box.
	useEffect(() => {
		if (heldFor === null) {
			return;
		}

		if (heldFor !== box.screen) {
			setHeldFor(null);
		} else if (!attachments.isUploading) {
			setHeldFor(null);
			submitDraft();
		}
	}, [heldFor, box.screen, attachments.isUploading]);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		submitDraft();
	};

	const handleFieldKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
		if (slash.handleKey(event)) {
			return;
		}

		// Enter sends, Shift+Enter is a new line; a composing IME keeps its Enter.
		if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			submitDraft();
		}
	};

	const isShowingWords = isDictating || liveWords !== null;
	const fieldValue = isShowingWords ? readDictatingField(draft, liveWords) : draft;

	// Grows with the words up to its CSS max height, then scrolls; live words keep their end in view.
	useLayoutEffect(() => {
		const field = fieldRef.current;

		if (!field) {
			return;
		}

		field.style.height = 'auto';
		field.style.height = `${field.scrollHeight}px`;

		if (isShowingWords) {
			field.scrollTop = field.scrollHeight;
		}
	}, [fieldValue, isShowingWords]);

	// A dictation under way keeps its box: what was said is never hidden.
	const inactiveRef = isShowingWords ? null : readInactiveScreen(state);

	if (inactiveRef) {
		return (
			<div className="vo-field composer inactive">
				<span className="c-dim">
					{readSessionLabel(state, inactiveRef)} isn't active: activate it to write to it.
				</span>
				{/* One group on the right, as in the box: spread apart, the clip would sit mid-bar. */}
				<div className="composer-side">
					{queueChip}
					<AttachButton attachments={attachments} />
					<button
						type="button"
						className="btn sm primary"
						onClick={() => send({ type: 'action', action: { type: 'activate', ref: inactiveRef } })}
					>
						Activate
					</button>
				</div>
			</div>
		);
	}

	return (
		<form className={`vo-field composer ${isDictating ? 'dictating' : ''}`} onSubmit={handleSubmit}>
			<SlashMenu slash={slash} onPicked={() => fieldRef.current?.focus()} />
			{screenRef ? <ModeChip {...readModeChipProps(state, screenRef, send)} /> : null}
			{screenRef ? <ModelChip {...readModelChipProps(state, screenRef, send)} /> : null}
			<textarea
				ref={fieldRef}
				rows={1}
				value={fieldValue}
				readOnly={isShowingWords}
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={handleFieldKey}
				placeholder={
					isDictating
						? 'Dictating: take your time, pauses are fine. Done when you are…'
						: screenRef
							? `Message ${readSessionLabel(state, screenRef)}…`
							: 'Open a session to write to it, or type / for commands…'
				}
				aria-label="Type a message"
			/>
			{/* The field is read-only while words come in: a screen reader hears them here, as heard. */}
			{isShowingWords ? (
				<span className="sr-only" aria-live="polite">
					{liveWords ?? ''}
				</span>
			) : null}
			<div className="composer-side">
				{queueChip}
				{isDictating ? (
					<>
						<span className="dictation-clock" title="Dictating for">
							<i aria-hidden="true" />
							{formatElapsed(elapsedMs)}
						</span>
						<button
							type="button"
							className={`btn sm ghost ${dictation.isDiscardArmed ? 'armed' : ''}`}
							onClick={dictation.discard}
						>
							{dictation.isDiscardArmed ? 'Discard all?' : 'Discard'}
						</button>
						<button ref={doneRef} type="button" className="btn sm primary" onClick={dictation.stop}>
							Done
						</button>
					</>
				) : null}
				{isHeld ? <span className="c-dim">sending once uploaded…</span> : null}
				{!isDictating && attachments.ref ? <AttachButton attachments={attachments} /> : null}
				{blockedHint && !isDictating && !isTooLong ? (
					<span className="composer-hint" role="status">
						{blockedHint}
					</span>
				) : null}
				{dictation.error && !isDictating ? (
					<span className="too-long dictation-error" role="alert">
						{dictation.error.message}
						<button type="button" className="btn sm ghost" onClick={dictation.dismissError}>
							Dismiss
						</button>
					</span>
				) : null}
				{isTooLong ? (
					<span className="too-long" role="alert">
						Too long to send: {draftChars.toLocaleString('en')} of{' '}
						{MAX_TEXT_CHARS.toLocaleString('en')} characters
					</span>
				) : null}
				{!isDictating && screenRef && screenContext ? (
					<ContextMeter sessionRef={screenRef} context={screenContext} send={send} />
				) : null}
				{isShowingWords ? null : <MicButton dictation={dictation} />}
			</div>
		</form>
	);
};
