// A session's messages from before Claude Code last compacted it, read off its transcript file: the
// SDK gives only what follows the compaction, which leaves a long session's page nearly empty after a
// restart. Read from the end in chunks, since a transcript can be over 100 MB.
import { type FileHandle, open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { safeJson } from '../shared/safe-json.js';
import type { TranscriptMessage } from './history.js';

const CHUNK_BYTES = 4 * 1024 * 1024;
// Images make single lines megabytes long: past this, what was found so far is enough.
const MAX_BYTES = 96 * 1024 * 1024;
const NEWLINE = 10;

const configDirOf = (): string => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

// The session's transcript, whichever folder it ran in. Of two, the first that is not empty: the one the
// SDK reads, so what came before a compaction and what follows it are one conversation.
export const findTranscript = async (
	sessionId: string,
	configDir = configDirOf(),
): Promise<string | null> => {
	const projects = join(configDir, 'projects');
	const folders = await readdir(projects).catch(() => []);

	for (const folder of folders) {
		const path = join(projects, folder, `${sessionId}.jsonl`);
		const info = await stat(path).catch(() => null);

		if (info?.isFile() && info.size > 0) {
			return path;
		}
	}

	return null;
};

// The file's lines, the last one first.
async function* readLinesBackward(
	file: FileHandle,
	chunkBytes: number,
	maxBytes: number,
): AsyncGenerator<string> {
	const { size } = await file.stat();
	const floor = Math.max(0, size - maxBytes);
	// The start of a line whose rest was already read, in pieces, the earliest first.
	let rest: Buffer[] = [];
	let end = size;

	while (end > floor) {
		const start = Math.max(floor, end - chunkBytes);
		const chunk = Buffer.alloc(end - start);

		await file.read(chunk, 0, chunk.length, start);
		let lineEnd = chunk.length;

		for (
			let at = chunk.lastIndexOf(NEWLINE);
			at !== -1;
			at = at === 0 ? -1 : chunk.lastIndexOf(NEWLINE, at - 1)
		) {
			yield Buffer.concat([chunk.subarray(at + 1, lineEnd), ...rest]).toString('utf8');
			rest = [];
			lineEnd = at;
		}

		rest = [chunk.subarray(0, lineEnd), ...rest];
		end = start;
	}

	// Cut by the limit, it is only the end of a line.
	if (floor === 0) {
		yield Buffer.concat(rest).toString('utf8');
	}
}

// Words sent while Claude was working are no message of their own in the file: they hang on the turn.
interface QueuedCommand {
	type: string;
	prompt?: unknown;
	source_uuid?: string;
	isMeta?: boolean;
}

export type TranscriptLine = TranscriptMessage & {
	subtype?: string;
	forkedFrom?: unknown;
	parentUuid?: string | null;
	logicalParentUuid?: string | null;
	attachment?: QueuedCommand;
};

const isPrompt = ({ type, message, isSidechain }: TranscriptMessage): boolean => {
	const content = message?.content;

	return (
		type === 'user' &&
		!isSidechain &&
		!(
			Array.isArray(content) &&
			content.some((part: { type?: string }) => part.type === 'tool_result')
		)
	);
};

/** The message a transcript's line is, words sent mid-turn included; null for any other line. */
export const readLineMessage = (line: TranscriptLine): TranscriptMessage | null => {
	if (line.type === 'user' || line.type === 'assistant') {
		return line;
	}

	const { attachment } = line;

	if (line.type !== 'attachment' || attachment?.type !== 'queued_command') {
		return null;
	}

	return {
		type: 'user',
		uuid: attachment.source_uuid || line.uuid,
		message: { content: attachment.prompt },
		...(line.timestamp ? { timestamp: line.timestamp } : {}),
		...(attachment.isMeta ? { isMeta: true } : {}),
	};
};

interface ReadBeforeCompactionParams {
	path: string;
	// What the SDK gave already: messages a compaction kept are never shown twice.
	seen: ReadonlySet<string>;
	limit: number;
	chunkBytes?: number;
	maxBytes?: number;
}

// The newest messages from before the last compaction, oldest first; none when it never compacted.
export const readBeforeCompaction = async ({
	path,
	seen,
	limit,
	chunkBytes = CHUNK_BYTES,
	maxBytes = MAX_BYTES,
}: ReadBeforeCompactionParams): Promise<TranscriptMessage[]> => {
	const file = await open(path, 'r');
	const messages: TranscriptMessage[] = [];
	const known = new Set(seen);
	// A prompt answers the line it names. What stands between them was rewound away; kept aside until that
	// line is found, since a file that does not hold it says nothing about them.
	let answered: string | null = null;
	let aside: TranscriptMessage[] = [];
	let isBefore = false;

	try {
		for await (const text of readLinesBackward(file, chunkBytes, maxBytes)) {
			// A line still being written does not parse, and is skipped.
			const line = safeJson(text) as TranscriptLine | null | undefined;

			// A forked task's copy of the main session's conversation is not the task's own.
			if (line?.forkedFrom) {
				break;
			}

			if (line && line.uuid === answered) {
				answered = null;
				aside = [];
			}

			if (line?.type === 'system' && line.subtype === 'compact_boundary') {
				isBefore = true;
				answered ??= line.logicalParentUuid ?? null;

				continue;
			}

			const message = isBefore && line ? readLineMessage(line) : null;

			if (message && !known.has(message.uuid)) {
				known.add(message.uuid);

				if (answered) {
					aside.push(message);
				} else {
					messages.push(message);
					answered = isPrompt(message) ? (line?.parentUuid ?? null) : null;
				}
			}

			// The first prompt of the conversation: what is older was rewound away.
			const isFirst = message !== null && line?.parentUuid === null && isPrompt(message);

			if (messages.length >= limit || (isFirst && !answered)) {
				break;
			}
		}
	} finally {
		await file.close();
	}

	return [...messages, ...aside].slice(0, limit).reverse();
};
