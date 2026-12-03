// The message box of a session in the Voice OS tab: voice (coming with generative-ui), the words,
// the session's model and permission mode, how full its context is, files, dictation and send. Every
// change is a chat API action; what the session takes shows when its read comes back.
import {
	type ClipboardEvent,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from 'react';
import type { ApiSession } from '../../api/schema.js';
import { MODE_LABELS } from '../../shared/modes.js';
import { SESSION_MODES, type ClientMessage, type SessionMode } from '../../shared/protocol.js';
import { AttachmentChips } from '../components/AttachmentChips.js';
import { ContextMeter } from '../components/ContextMeter.js';
import { MicIcon } from '../components/icons.js';
import { describeSessionModel } from '../models.js';
import type { Dispatch } from '../types.js';
import type { Upload } from '../use-attachments.js';
import { useDismiss } from '../use-dismiss.js';
import { useOsActions } from './os-context.js';
import { useOsClient } from './use-os.js';

// What the box sends when it holds only files: the files are the message (as the page's box does).
const ATTACHED_ONLY_TEXT = '(attached)';
const MAX_BOX_PX = 180;

const MODE_HINTS: Record<SessionMode, string> = {
	auto: "Claude Code's classifier decides",
	plan: 'It plans and changes nothing',
	ask: 'Every permission comes to you',
	skip: 'It runs everything, nothing checked',
};

interface ChipMenuProps<T extends string> {
	label: string;
	title: string;
	className: string;
	options: { id: T; name: string; hint: string }[];
	current: T | null;
	onPick: (id: T) => void;
}

const ChipMenu = <T extends string>({
	label,
	title,
	className,
	options,
	current,
	onPick,
}: ChipMenuProps<T>) => {
	const [isOpen, setIsOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const close = useCallback(() => setIsOpen(false), []);

	useDismiss(isOpen, wrapRef, close);

	if (options.length === 0) {
		return (
			<div className="perm-wrap">
				<span className={`perm-chip ${className}`} title={title}>
					{label}
				</span>
			</div>
		);
	}

	return (
		<div className="perm-wrap" ref={wrapRef}>
			<button
				type="button"
				className={`perm-chip ${className}`}
				aria-haspopup="menu"
				aria-expanded={isOpen}
				aria-label={title}
				title={title}
				onClick={() => setIsOpen((open) => !open)}
			>
				{label}
			</button>
			{isOpen && (
				<div className="perm-menu os-chip-menu" role="menu">
					{options.map((option) => (
						<button
							key={option.id}
							type="button"
							role="menuitemradio"
							aria-checked={option.id === current}
							className={`perm-option ${option.id} ${option.id === current ? 'on' : ''}`}
							onClick={() => {
								setIsOpen(false);

								if (option.id !== current) {
									onPick(option.id);
								}
							}}
						>
							<span className="name">{option.name}</span>
							<span className="hint">{option.hint}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
};

interface OsComposerProps {
	session: ApiSession;
	// What the card calls it: a task by its title.
	title: string;
	dispatch: Dispatch;
}

// Typed words per session, kept while the tab is open: going to another card and back keeps them.
const drafts = new Map<string, string>();

let uploadCounter = 0;

export const OsComposer = ({ session, title, dispatch }: OsComposerProps) => {
	const client = useOsClient();
	const { act, toast, isPhone } = useOsActions();
	const ref = session.ref;
	const [text, setText] = useState(() => drafts.get(ref) ?? '');
	const [uploads, setUploads] = useState<Upload[]>([]);
	const [isSending, setIsSending] = useState(false);
	const boxRef = useRef<HTMLTextAreaElement | null>(null);
	const fileRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		drafts.set(ref, text);
	}, [ref, text]);

	// The box grows with its words, up to a few lines, then scrolls.
	useEffect(() => {
		const box = boxRef.current;

		if (box) {
			box.style.height = 'auto';
			box.style.height = `${Math.min(box.scrollHeight, MAX_BOX_PX)}px`;
		}
	}, [text]);

	const attach = (files: File[]) => {
		for (const file of files) {
			uploadCounter += 1;
			const key = `u${uploadCounter}`;

			setUploads((current) => [...current, { key, name: file.name || 'pasted', error: null }]);
			void client
				.upload(ref, file)
				.then((error) =>
					setUploads((current) =>
						error
							? current.map((upload) => (upload.key === key ? { ...upload, error } : upload))
							: current.filter((upload) => upload.key !== key),
					),
				);
		}
	};

	const send = async () => {
		const words = text.trim();
		const hasFiles = session.attachments.length > 0;

		if ((!words && !hasFiles) || isSending) {
			return;
		}

		setIsSending(true);
		const result = await act({
			method: 'POST',
			path: `/sessions/${encodeURIComponent(ref)}/send`,
			body: { text: words || ATTACHED_ONLY_TEXT },
		});

		setIsSending(false);

		if (result.ok) {
			setText('');
			drafts.delete(ref);

			if (result.isQueued) {
				toast(`Queued: it goes to ${title} once it can take it`, 'running');
			}
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !isPhone) {
			event.preventDefault();
			void send();
		}
	};

	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = [...event.clipboardData.files];

		if (files.length > 0) {
			event.preventDefault();
			attach(files);
		}
	};

	// ContextMeter speaks the page's ClientMessage: its /compact and /clear go as words.
	const sendMessage = (message: ClientMessage) => {
		if (message.type === 'action') {
			dispatch(message.action);
		}
	};

	const model = session.model;
	const modelLabel = model ? describeSessionModel(model, session.context?.max ?? null) : null;
	const canChooseMode = session.kind !== 'setup';
	const chips = (
		<>
			{model && modelLabel && (
				<ChipMenu
					label={modelLabel}
					title={`Model: ${model}`}
					className="model-chip"
					current={session.models.find((row) => row.id === model)?.id ?? null}
					options={session.models.map((row) => ({
						id: row.id,
						name: row.name,
						hint: row.description,
					}))}
					onPick={(next) => dispatch({ type: 'set_model', ref, model: next })}
				/>
			)}
			{canChooseMode && (
				<ChipMenu<SessionMode>
					label={session.mode === 'skip' ? 'Skip' : MODE_LABELS[session.mode]}
					title={`Permission mode: ${MODE_LABELS[session.mode]}`}
					className={session.mode}
					current={session.mode}
					options={SESSION_MODES.map((mode) => ({
						id: mode,
						name: MODE_LABELS[mode],
						hint: MODE_HINTS[mode],
					}))}
					onPick={(mode) => dispatch({ type: 'set_mode', ref, mode, by: 'page' })}
				/>
			)}
			{session.context && (
				<ContextMeter sessionRef={ref} context={session.context} send={sendMessage} />
			)}
		</>
	);

	return (
		<div className="os-composer-wrap">
			<AttachmentChips
				attachments={{
					ref,
					waiting: session.attachments,
					uploads,
					isUploading: uploads.some((upload) => !upload.error),
					note: null,
					attach,
					remove: (id) => dispatch({ type: 'attachment_removed', ref, id }),
					dismiss: (key) => setUploads((current) => current.filter((upload) => upload.key !== key)),
				}}
			/>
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
						onPaste={onPaste}
					/>
				</label>
				{!isPhone && chips}
				<button
					type="button"
					className="os-icon-btn"
					aria-label="Attach a file"
					title="Attach a file"
					onClick={() => fileRef.current?.click()}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7" />
					</svg>
				</button>
				<input
					ref={fileRef}
					type="file"
					multiple
					hidden
					onChange={(event) => {
						attach([...(event.target.files ?? [])]);
						event.target.value = '';
					}}
				/>
				{/* Dictation runs over the page's live connection, which this tab never opens: it arrives with voice. */}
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
					disabled={isSending || (!text.trim() && session.attachments.length === 0)}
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
