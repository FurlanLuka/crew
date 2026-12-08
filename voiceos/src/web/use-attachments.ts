// Files the developer hands the session on screen: pasted, dropped anywhere on the page, or picked
// with the paperclip. Each is uploaded on its own; once the server has it, it is a chip in the state
// (every tab shows it) and leaves this hook's list. What is still uploading, or was refused, lives
// only here.
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_ATTACHMENTS, type Attachment } from '../shared/protocol.js';
import { checkAttachment } from './attachment-check.js';

export interface Upload {
	key: string;
	name: string;
	// Set when it did not go: said on its chip until dismissed.
	error: string | null;
}

export interface Attachments {
	ref: string | null;
	waiting: Attachment[];
	uploads: Upload[];
	isUploading: boolean;
	// A line for an attach that had nowhere to go.
	note: string | null;
	attach: (files: File[]) => void;
	remove: (id: string) => void;
	dismiss: (key: string) => void;
}

// null: it is in; otherwise why it was refused.
export type UploadFile = (ref: string, file: File) => Promise<string | null>;

interface UseAttachmentsParams {
	// The session the files are for; null when none is on screen.
	sessionRef: string | null;
	// Its files the server already has.
	waiting: Attachment[];
	remove: (id: string) => void;
	upload?: UploadFile;
}

// What the box sends when it holds only files: the files are the message.
export const ATTACHED_ONLY_TEXT = '(attached)';

const NO_SESSION_NOTE = 'Open a session to attach files.';
const NOTE_MS = 4000;

const readError = async (response: Response): Promise<string> => {
	try {
		const body = (await response.json()) as { error?: unknown };

		return typeof body.error === 'string' ? body.error : `failed (${response.status})`;
	} catch {
		return `failed (${response.status})`;
	}
};

// The page's own upload: POST /api/attach, which both tabs use.
export const uploadToPage: UploadFile = async (ref, file) => {
	try {
		const response = await fetch(`/api/attach?${new URLSearchParams({ ref }).toString()}`, {
			method: 'POST',
			headers: {
				'content-type': file.type || 'application/octet-stream',
				// A header carries Latin-1 only; the server decodes it.
				'x-file-name': encodeURIComponent(file.name || 'pasted'),
			},
			body: file,
		});

		return response.ok ? null : await readError(response);
	} catch {
		return "could not reach crew's server";
	}
};

const readFiles = (data: DataTransfer | null): File[] => (data ? [...data.files] : []);

const hasFiles = (data: DataTransfer | null): boolean =>
	Boolean(data && [...data.types].includes('Files'));

let uploadCounter = 0;

export const useAttachments = ({
	sessionRef,
	waiting,
	remove,
	upload = uploadToPage,
}: UseAttachmentsParams): Attachments => {
	const [uploads, setUploads] = useState<Upload[]>([]);
	const [note, setNote] = useState<string | null>(null);
	// Read by the page listeners, which are added once.
	// A refused chip takes no room: it never reaches the session.
	const room = MAX_ATTACHMENTS - waiting.length - uploads.filter((upload) => !upload.error).length;
	const latest = useRef({ sessionRef, room, upload });

	latest.current = { sessionRef, room, upload };

	useEffect(() => {
		if (!note) {
			return;
		}

		const timer = setTimeout(() => setNote(null), NOTE_MS);

		return () => clearTimeout(timer);
	}, [note]);

	// Another session on screen: what was refused there is no longer this one's.
	useEffect(() => setUploads((current) => current.filter((item) => !item.error)), [sessionRef]);

	const attach = useCallback((files: File[]) => {
		const { sessionRef: ref, room, upload: send } = latest.current;

		if (files.length === 0) {
			return;
		}

		if (!ref) {
			setNote(NO_SESSION_NOTE);

			return;
		}

		// Counted as they are accepted: a refused file in the same drop takes no room either.
		let accepted = 0;

		for (const file of files) {
			const key = `u${++uploadCounter}`;
			const refusal = checkAttachment({ file, room: room - accepted });

			setUploads((current) => [...current, { key, name: file.name || 'pasted', error: refusal }]);

			if (refusal) {
				continue;
			}

			accepted++;
			void send(ref, file).then((error) =>
				setUploads((current) =>
					error
						? current.map((item) => (item.key === key ? { ...item, error } : item))
						: current.filter((item) => item.key !== key),
				),
			);
		}
	}, []);

	// Paste and drop anywhere on the page reach this session (the paperclip always does).
	useEffect(() => {
		const handlePaste = (event: ClipboardEvent) => {
			const files = readFiles(event.clipboardData);

			// Plain text pastes as always.
			if (files.length > 0) {
				event.preventDefault();
				attach(files);
			}
		};

		// Without this, a file dropped on the box only puts its path there, and one dropped elsewhere
		// opens in the tab.
		const handleDragOver = (event: DragEvent) => {
			if (hasFiles(event.dataTransfer)) {
				event.preventDefault();
			}
		};

		const handleDrop = (event: DragEvent) => {
			if (hasFiles(event.dataTransfer)) {
				event.preventDefault();
				attach(readFiles(event.dataTransfer));
			}
		};

		window.addEventListener('paste', handlePaste);
		window.addEventListener('dragover', handleDragOver);
		window.addEventListener('drop', handleDrop);

		return () => {
			window.removeEventListener('paste', handlePaste);
			window.removeEventListener('dragover', handleDragOver);
			window.removeEventListener('drop', handleDrop);
		};
	}, [attach]);

	return {
		ref: sessionRef,
		waiting,
		uploads,
		isUploading: uploads.some((item) => !item.error),
		note,
		attach,
		remove,
		dismiss: (key) => setUploads((current) => current.filter((item) => item.key !== key)),
	};
};
