// The phone's bar, one field: the words in the middle and one action on the right — send what is
// typed, or the mic to dictate. A dictation shows its live words in the middle, with Discard and Done;
// Done leaves its words in the box, verbatim, to send from there. Typing is for a session: off one
// (Home, Settings), a box would only bring up the keyboard for nothing. No attachments here. On an
// iPad the session's mode and model sit in the field, left of the words, and its context on the
// right; a phone or a narrow window has one icon there that opens them (SessionMenu).
import {
	type FormEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useLayoutEffect,
	useRef,
} from 'react';
import { canRun } from '../../../shared/active.js';
import { isTaskRef } from '../../../shared/machine-ref.js';
import { readSessionLabel } from '../../../shared/machines.js';
import { type ClientMessage, MAX_TEXT_CHARS, type State } from '../../../shared/protocol.js';
import { holdsTypedWords } from '../../../state/asks.js';
import { readScreenRef } from '../../../state/helpers.js';
import { readBlockedHint } from '../../box-hint.js';
import { appendDictation, readDictatingField } from '../../dictation.js';
import { describeMicHelp, readPlatform } from '../../phone.js';
import { useSlashCommands } from '../../use-slash-commands.js';
import type { Dictation } from '../../use-dictation.js';
import type { Draft } from '../../use-drafts.js';
import { isStandalone } from './InstallGuide.js';
import { ContextMeter } from '../ContextMeter.js';
import { ModeChip, readModeChipProps } from '../ModeChip.js';
import { ModelChip, readModelChipProps } from '../ModelChip.js';
import { SlashMenu } from '../SlashMenu.js';
import { SessionMenu } from './SessionMenu.js';
import { CloseIcon, MicIcon, SendIcon } from './phone-icons.js';

interface PhoneBarProps {
	state: State;
	dictation: Dictation;
	// Held above the bar, per screen: what is typed for one session stays with it.
	box: Draft;
	// Room for the session's chips in the field; else one icon opens them.
	hasChips: boolean;
	send: (message: ClientMessage) => void;
}

// The screen's session when it cannot run: a task runs whenever its workstream is known.
const readInactiveScreen = (state: State): string | null => {
	const ref = readScreenRef(state);

	// A task is never activated: one whose workstream is gone has nothing to offer here.
	return ref && state.sessions[ref] && !isTaskRef(ref) && !canRun(state, ref) ? ref : null;
};

export const PhoneBar = ({ state, dictation, box, hasChips, send }: PhoneBarProps) => {
	const { draft, setDraft } = box;
	const fieldRef = useRef<HTMLTextAreaElement | null>(null);
	const { isDictating, liveWords, micStatus } = dictation;
	const screenRef = readScreenRef(state);
	const sessionRef = screenRef && state.sessions[screenRef] ? screenRef : null;
	const slash = useSlashCommands({
		commands: (sessionRef && state.sessions[sessionRef]?.commands) || [],
		sessionRef,
		text: draft,
		setText: setDraft,
		send,
	});
	const isShowingWords = isDictating || liveWords !== null;
	const isTooLong = draft.trim().length > MAX_TEXT_CHARS;
	const chipsRef = hasChips ? sessionRef : null;
	const context = chipsRef ? state.sessions[chipsRef]?.context : null;
	const inactiveRef = isShowingWords ? null : readInactiveScreen(state);
	// Words in the box are never hidden: a kept dictation shows off a session too.
	const isTyping = sessionRef !== null || draft.length > 0;
	const isAskOpen = sessionRef !== null && holdsTypedWords(state, sessionRef, draft);
	const blockedHint = readBlockedHint({ draft, hasSession: sessionRef !== null, isAskOpen });
	const { kept, takeKept } = dictation;

	// Taken once: a bar mounted later (back from Home) never gets the same words again.
	useEffect(() => {
		if (kept) {
			takeKept();
			setDraft((typed) => appendDictation(typed, kept.text));
		}
	}, [kept, takeKept, setDraft]);

	useLayoutEffect(() => {
		const field = fieldRef.current;

		if (field) {
			field.style.height = 'auto';
			field.style.height = `${field.scrollHeight}px`;
		}
	}, [draft]);

	const submit = (event?: FormEvent) => {
		event?.preventDefault();

		if (!draft.trim() || isTooLong || isDictating) {
			return;
		}

		if (slash.runTyped(draft)) {
			setDraft('');

			return;
		}

		// Off a session, or while it waits on its buttons, the words stay in the box.
		if (!sessionRef || isAskOpen) {
			return;
		}

		send({ type: 'utterance', text: draft.trim() });
		setDraft('');
	};

	const handleFieldKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
		if (slash.handleKey(event)) {
			return;
		}

		if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			submit();
		}
	};

	if (inactiveRef) {
		return (
			<footer className="vo-bar phone-bar">
				<div className="vo-field composer mbar inactive">
					<span className="words hint">{readSessionLabel(state, inactiveRef)} isn't active</span>
					<button
						type="button"
						className="btn sm primary"
						onClick={() => send({ type: 'action', action: { type: 'activate', ref: inactiveRef } })}
					>
						Activate
					</button>
				</div>
			</footer>
		);
	}

	const middle = isShowingWords ? (
		<span className={`words ${liveWords || draft ? '' : 'hint'}`} aria-live="polite">
			{readDictatingField(draft, liveWords) || 'Dictating: take your time'}
		</span>
	) : isTyping ? (
		<textarea
			ref={fieldRef}
			rows={1}
			value={draft}
			onChange={(event) => setDraft(event.target.value)}
			onKeyDown={handleFieldKey}
			placeholder={
				chipsRef
					? 'Message'
					: sessionRef
						? `Message ${readSessionLabel(state, sessionRef)}`
						: undefined
			}
			aria-label="Type a message"
		/>
	) : (
		<span className="words hint">Open a session to type</span>
	);

	const mic = dictation.isAvailable ? (
		<button
			type="button"
			className="talk-btn"
			aria-label="Dictate"
			onClick={() => void dictation.start()}
		>
			<MicIcon />
		</button>
	) : null;

	const right = isDictating ? (
		<>
			<button
				type="button"
				className={`discard-btn ${dictation.isDiscardArmed ? 'armed' : ''}`}
				aria-label={dictation.isDiscardArmed ? 'Discard all?' : 'Discard'}
				onClick={dictation.discard}
			>
				{dictation.isDiscardArmed ? 'Discard all?' : <CloseIcon />}
			</button>
			<button type="button" className="send-btn" aria-label="Done" onClick={dictation.stop}>
				Done
			</button>
		</>
	) : isShowingWords ? null : blockedHint ? null : draft.trim() ? (
		<button type="submit" className="send-btn" aria-label="Send">
			<SendIcon />
		</button>
	) : (
		mic
	);

	const isTall = isShowingWords || draft.includes('\n');
	const fieldClass = [
		'vo-field composer mbar',
		isDictating ? 'hot' : '',
		isTall ? 'tall' : '',
		chipsRef ? 'has-chips' : '',
	]
		.filter(Boolean)
		.join(' ');

	return (
		<footer className="vo-bar phone-bar">
			{micStatus === 'denied' && (
				<p className="phone-note mic-help" role="alert">
					{describeMicHelp(
						readPlatform(navigator.userAgent, navigator.maxTouchPoints),
						isStandalone(),
					)}
				</p>
			)}
			<form className={fieldClass} onSubmit={submit}>
				{isTyping && !isShowingWords && (
					<SlashMenu slash={slash} onPicked={() => fieldRef.current?.focus()} />
				)}
				{chipsRef && (
					<div className="mbar-chips">
						<ModeChip key={`mode ${chipsRef}`} {...readModeChipProps(state, chipsRef, send)} />
						<ModelChip
							key={`model ${chipsRef}`}
							{...readModelChipProps(state, chipsRef, send)}
							isShort
						/>
					</div>
				)}
				{!hasChips && sessionRef && !isShowingWords && (
					<SessionMenu key={sessionRef} state={state} sessionRef={sessionRef} send={send} />
				)}
				{middle}
				{chipsRef && context && (
					<ContextMeter
						key={chipsRef}
						sessionRef={chipsRef}
						context={context}
						send={send}
						shows="percent"
					/>
				)}
				{right}
			</form>
			{blockedHint && !isShowingWords && !isTooLong && (
				<p className="phone-note" role="status">
					{blockedHint}
				</p>
			)}
			{dictation.error && !isDictating && (
				<p className="phone-note dictation-error" role="alert">
					{dictation.error.message}
					<button type="button" className="btn sm ghost" onClick={dictation.dismissError}>
						Dismiss
					</button>
				</p>
			)}
			{isTooLong && (
				<p className="phone-note" role="alert">
					Too long to send: {draft.trim().length.toLocaleString('en')} of{' '}
					{MAX_TEXT_CHARS.toLocaleString('en')} characters
				</p>
			)}
		</footer>
	);
};
