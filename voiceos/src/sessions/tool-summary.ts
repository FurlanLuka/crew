// How a tool call reads in one line: in the stream, a permission ask, a sub-agent's step.
import { SEARCH_TOOL } from './peer-search.js';

const MAX_SUMMARY_CHARS = 140;

export const clipText = (text: string, limit = MAX_SUMMARY_CHARS): string => {
	const flat = text.replace(/\s+/g, ' ').trim();

	return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

export const readString = (value: unknown): string => {
	return typeof value === 'string' ? value : '';
};

const shortenPath = (path: string, cwd?: string): string => {
	if (cwd && path.startsWith(`${cwd}/`)) {
		return path.slice(cwd.length + 1);
	}

	const parts = path.split('/');

	return parts.length > 3 ? parts.slice(-3).join('/') : path;
};

const MAX_CREW_COMMAND_CHARS = 1_000;

// A command of Crew's, kept long enough to read what it sets up from it: one line often adds the repo,
// checks it and makes its workstream. The page shows its start.
export const summarizeCrewCommand = (command: unknown): string =>
	`run ${clipText(readString(command), MAX_CREW_COMMAND_CHARS)}`;

export const summarizeTool = (
	name: string,
	input: Record<string, unknown>,
	cwd?: string,
): string => {
	switch (name) {
		case 'Bash':
			return `run ${clipText(readString(input.command))}`;
		case 'Read':
			return `read ${shortenPath(readString(input.file_path), cwd)}`;
		case 'Edit':
		case 'MultiEdit':
			return `edit ${shortenPath(readString(input.file_path), cwd)}`;
		case 'Write':
			return `write ${shortenPath(readString(input.file_path), cwd)}`;
		case 'NotebookEdit':
			return `edit notebook ${shortenPath(readString(input.notebook_path), cwd)}`;
		case 'Grep':
			return `search for ${clipText(readString(input.pattern), 60)}`;
		case 'Glob':
			return `find files matching ${clipText(readString(input.pattern), 60)}`;
		case SEARCH_TOOL:
			return readString(input.pattern)
				? `search for ${clipText(readString(input.pattern), 60)}`
				: `find files named ${clipText(readString(input.name), 60)}`;
		case 'WebFetch':
			return `fetch ${clipText(readString(input.url), 80)}`;
		case 'WebSearch':
			return `search the web for ${clipText(readString(input.query), 60)}`;
		case 'Agent':
		case 'Task':
			return `start a subagent: ${clipText(readString(input.description), 80)}`;
		case 'ExitPlanMode':
			return 'present its plan';
		case 'AskUserQuestion':
			return 'ask you a question';
		default:
			return name.startsWith('mcp__')
				? `use ${name.split('__').slice(1).join(' ')}`
				: `use ${name}`;
	}
};

export const getContentBlocks = (message: {
	message?: { content?: unknown };
}): Record<string, unknown>[] => {
	const content = message.message?.content;

	return Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
};

// A tool result's text, whether the SDK gave a string or text blocks.
export const extractResultText = (content: unknown): string => {
	if (typeof content === 'string') {
		return content;
	}

	if (!Array.isArray(content)) {
		return '';
	}

	return content.map((part) => readString((part as Record<string, unknown>).text)).join(' ');
};

// A result line as the stream keeps it, the session's and a sub-agent's alike: its first line, short.
const RESULT_SUMMARY_CHARS = 160;

export const summarizeResult = (block: {
	is_error?: unknown;
	content?: unknown;
}): { ok: boolean; summary: string } => {
	const ok = block.is_error !== true;
	const firstLine = extractResultText(block.content).split('\n')[0] ?? '';

	return { ok, summary: clipText(firstLine, RESULT_SUMMARY_CHARS) || (ok ? 'done' : 'failed') };
};
