import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { isRetryText } from '../shared/approval.js';
import type { StreamItem } from '../shared/protocol.js';
import type { Observation } from '../shared/protocol.js';
import { STREAM_ITEMS_KEPT, createStreamItem, isShownAlready } from '../state/helpers.js';
import { createLogger } from '../log.js';
import { createMapContext, mapMessage, type MediaHooks, type RawMessage } from './events.js';
import { createMediaHooks, type ImageSource } from './media.js';
import { splitAttachedNote, toPastAttachment } from './attachments.js';
import { stripReminder } from '../changelog/reminder.js';
import { stripBriefing } from './voice-context.js';
import { HAND_NOTE } from '../state/tasks.js';
import { findTranscript, readBeforeCompaction } from './transcript-tail.js';

const log = createLogger('history');

export type TranscriptMessage = RawMessage & {
	uuid: string;
	timestamp?: string;
	isMeta?: boolean;
	// The SDK's own spelling of it.
	is_meta?: boolean;
	isCompactSummary?: boolean;
	isSidechain?: boolean;
};

const HARNESS_TEXT_PATTERN =
	/^\s*(?:<artifact-content-authored-by-others\/>\s*)?(\[Request interrupted|<command-name>|<command-message>|<local-command-stdout>|<local-command-stderr>|<system-reminder>|<task-notification>|<bash-input>|<bash-stdout>|Caveat: The messages below|This session is being continued from a previous conversation)/;

const extractPromptText = (message: TranscriptMessage): string | null => {
	const content = message.message?.content;

	if (typeof content === 'string') {
		return content;
	}

	if (!Array.isArray(content)) {
		return null;
	}

	const parts = content as Record<string, unknown>[];

	if (parts.some((part) => part.type === 'tool_result')) {
		return null;
	}

	return parts
		.filter((part) => part.type === 'text' && typeof part.text === 'string')
		.map((part) => part.text as string)
		.join('\n');
};

export interface TypedWords {
	text: string;
	paths: string[];
	// A task's hand-over: the server's words, in that task's name
	from?: string;
}

const readPrompt = (message: TranscriptMessage): string | null => {
	const said = message.type === 'user' ? extractPromptText(message) : null;

	// What crew put ahead of the words is no part of them.
	return said === null ? null : stripReminder(stripBriefing(said));
};

const readWords = (prompt: string): TypedWords | null => {
	// Harness text is what Claude Code adds to the user's turn that the developer never typed.
	if (!prompt.trim() || HARNESS_TEXT_PATTERN.test(prompt)) {
		return null;
	}

	const handed = readHandOver(prompt);

	// The files' note is the server's, never the developer's words: it comes back as chips.
	return {
		...splitAttachedNote(handed?.text ?? prompt),
		...(handed ? { from: handed.from } : {}),
	};
};

/** The developer's own words in a transcript's message; null when it holds none. */
export const readTyped = (message: TranscriptMessage): TypedWords | null => {
	const words = readWords(readPrompt(message) ?? '');

	return words?.text.trim() && !words.from && !isRetryText(words.text) ? words : null;
};

export interface ConvertHistoryToStreamParams {
	messages: TranscriptMessage[];
	ref: string;
	cwd?: string;
	now: number;
	media?: MediaHooks;
}

export const convertHistoryToStream = ({
	messages,
	ref,
	cwd,
	now,
	media,
}: ConvertHistoryToStreamParams): StreamItem[] => {
	// Diffs are not in the transcript, so a restored edit shows as its tool line and result only.
	const mapContext = createMapContext(ref, media);
	const items: StreamItem[] = [];

	for (const message of messages) {
		if (message.isMeta || message.is_meta || message.isSidechain || message.isCompactSummary) {
			continue;
		}

		const parsedAt = message.timestamp ? Date.parse(message.timestamp) : Number.NaN;
		const at = Number.isNaN(parsedAt) ? now : parsedAt;
		const prompt = readPrompt(message);

		if (prompt !== null) {
			const words = readWords(prompt);

			if (words) {
				const { text, paths, from } = words;

				items.push({
					id: `h:${message.uuid}`,
					at,
					kind: 'user',
					text,
					// A task's hand-over comes back as its card, labelled as live, never as the developer's.
					...(from ? { from } : {}),
					// The transcript keeps no flag: the retry's own words are what mark it.
					...(isRetryText(text) ? { isApproval: true as const } : {}),
					...(paths.length > 0 ? { attachments: paths.map(toPastAttachment) } : {}),
				});
			}

			continue;
		}

		for (const [index, observation] of mapMessage(message, mapContext, cwd).entries()) {
			// The same rule as live: a doc linked again or an image shown again is one line.
			const item = isShownAlready(items, observation)
				? null
				: createStreamItem({ observation, id: `h:${message.uuid}:${index}`, at });

			if (item) {
				items.push(item);
			}
		}
	}

	return items.slice(-STREAM_ITEMS_KEPT);
};

// The transcript keeps the hand-over as Claude read it: the server's note, then crew's text, which
// opens with the task ("Task store-front/main#3 hands its work over: …"). Earlier builds signed the
// note as Voice OS.
const HAND_NOTES = [HAND_NOTE, HAND_NOTE.replace('crew', 'Voice OS')];

const readHandOver = (prompt: string): { text: string; from: string } | null => {
	const note = HAND_NOTES.find((words) => prompt.startsWith(words));

	if (!note) {
		return null;
	}

	const text = prompt.slice(note.length).trim();
	const n = text.match(/^Task \S*#(\d+)/)?.[1];

	return { text, from: n ? `task #${n}` : 'a task' };
};

export type LoadTranscript = (sessionId: string) => Promise<TranscriptMessage[]>;

// Messages enough to fill the stream: tool results and hidden ones make no line of their own.
const MESSAGES_READ = STREAM_ITEMS_KEPT * 2;

// What came before the last compaction, which the SDK leaves out. Extra: without it the rest still shows.
const readEarlier = async (
	sessionId: string,
	recent: TranscriptMessage[],
): Promise<TranscriptMessage[]> => {
	if (recent.length >= MESSAGES_READ) {
		return [];
	}

	try {
		const path = await findTranscript(sessionId);

		return path
			? await readBeforeCompaction({
					path,
					seen: new Set(recent.map((message) => message.uuid)),
					limit: MESSAGES_READ - recent.length,
				})
			: [];
	} catch (error) {
		log.warn('history before the compaction unreadable', { sessionId, error: String(error) });

		return [];
	}
};

// Found by its id alone: a task's session runs in its scratch copy, not in its workstream's folder.
export const loadTranscript: LoadTranscript = async (sessionId) => {
	// The SDK types a message body as unknown; convertHistoryToStream reads it as the loose RawMessage.
	const recent = (await getSessionMessages(sessionId)) as unknown as TranscriptMessage[];

	return [...(await readEarlier(sessionId, recent)), ...recent];
};

interface StoredSession {
	sessionId: string;
}

export interface RestoreHistoryParams {
	dispatch: (observation: Observation) => void;
	sessions: Record<string, StoredSession>;
	getCwd: (ref: string) => string | null;
	// The session's folders, for which images it may show again.
	getImageSource: (ref: string) => ImageSource | undefined;
	// Where tool screenshots are kept; unset restores no images.
	mediaDir?: string;
	loadMessages: LoadTranscript;
	now?: () => number;
}

export const restoreHistory = async ({
	dispatch,
	sessions,
	getCwd,
	getImageSource,
	mediaDir,
	loadMessages,
	now = Date.now,
}: RestoreHistoryParams): Promise<void> => {
	for (const [ref, { sessionId }] of Object.entries(sessions)) {
		const cwd = getCwd(ref);

		if (!cwd) {
			continue;
		}

		// A session whose folders are unknown shows no images of its own: closed, never home by mistake.
		const imageSource = getImageSource(ref);
		const media =
			mediaDir && imageSource
				? createMediaHooks({
						session: imageSource,
						mediaDir,
						log: (message, fields) => log.info(message, { ref, ...fields }),
					})
				: undefined;

		// A transcript that cannot be read leaves that stream empty; the others still restore.
		try {
			const messages = await loadMessages(sessionId);
			const items = convertHistoryToStream({
				messages,
				ref,
				cwd,
				now: now(),
				...(media ? { media } : {}),
			});

			log.info('restored', { ref, messages: messages.length, items: items.length });

			if (items.length) {
				dispatch({ type: 'history_restored', ref, items });
			}
		} catch (error) {
			log.warn('history unreadable', { ref, error: String(error) });
		}
	}
};
