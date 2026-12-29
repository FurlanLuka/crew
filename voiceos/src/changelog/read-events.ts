import type { RawMessage } from '../sessions/events.js';
import {
	clipText,
	extractResultText,
	getContentBlocks,
	readString,
} from '../sessions/tool-summary.js';
import { readShownText, readSpokenTag } from '../shared/spoken-tags.js';
import { readWorkMark, stripWorkMarks } from '../shared/work-marks.js';
import type { ItemKind, SessionEvent } from './events.js';
import { readCommits, readPrTitle, readReleases } from './git-lines.js';

const AGENT_TEXT_CHARS = 500;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const TRACKED_TOOLS = new Set([...AGENT_TOOLS, 'Bash', 'AskUserQuestion', 'ExitPlanMode']);

interface ToolCall {
	name: string;
	input: Record<string, unknown>;
}

interface GitOperation {
	pr?: { number?: unknown; action?: unknown; changed?: unknown };
}

type Found = { kind: ItemKind; text: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads one session's messages, in order: a result says something only beside the call it answers. */
export const createSessionReader = (): ((message: RawMessage) => SessionEvent[]) => {
	const calls = new Map<string, ToolCall>();
	// Helpers sent off to work beside the session: their end comes as a notification.
	const helpers = new Map<string, string>();
	const prTitles = new Map<number, string>();
	let namesAnswered = false;

	const readPr = (command: string, operation: GitOperation | undefined): Found[] => {
		const pr = operation?.pr;

		// changed: false is a merge that had been done before
		if (typeof pr?.number !== 'number' || pr.changed === false) {
			return [];
		}

		if (pr.action === 'created') {
			prTitles.set(pr.number, readPrTitle(command));
		}

		const text = `#${pr.number} ${prTitles.get(pr.number) ?? ''}`.trim();

		if (pr.action === 'created') {
			return [{ kind: 'pr', text }];
		}

		return pr.action === 'merged' ? [{ kind: 'merged', text }] : [];
	};

	const readBash = (call: ToolCall, output: string, result: Record<string, unknown>): Found[] => {
		const command = readString(call.input.command);

		// Sent to the background, it has only begun
		if (result.backgroundTaskId) {
			return [];
		}

		return [
			...readCommits(command, output).map((text): Found => ({ kind: 'commit', text })),
			...readPr(command, result.gitOperation as GitOperation | undefined),
			...readReleases(command).map((text): Found => ({ kind: 'released', text })),
		];
	};

	const readAnswers = (result: Record<string, unknown>): Found[] =>
		isRecord(result.answers)
			? Object.entries(result.answers).map(
					([question, answer]): Found => ({
						kind: 'chose',
						text: `${question}\n${Array.isArray(answer) ? answer.join(', ') : readString(answer)}`,
					}),
				)
			: [];

	const readAgent = (
		id: string,
		call: ToolCall,
		output: string,
		result: Record<string, unknown>,
	): Found[] => {
		const task = readString(call.input.description);

		if (result.status === 'async_launched') {
			helpers.set(id, task);

			return [];
		}

		const report = readString(result.handbackReport) || output;

		return [{ kind: 'agent_done', text: clipText(`${task}: ${report}`, AGENT_TEXT_CHARS) }];
	};

	const readResult = (block: Record<string, unknown>, structured: unknown): Found[] => {
		const id = readString(block.tool_use_id);
		const call = calls.get(id);

		calls.delete(id);

		if (!call || block.is_error === true) {
			return [];
		}

		const output = extractResultText(block.content);
		const result = isRecord(structured) ? structured : {};

		if (call.name === 'Bash') {
			return readBash(call, output, result);
		}

		if (call.name === 'AskUserQuestion') {
			return readAnswers(result);
		}

		if (call.name === 'ExitPlanMode') {
			const plan = readString(result.plan) || readString(call.input.plan);
			const title = /^#+\s*(.+)$/m.exec(plan)?.[1] ?? '';

			return [{ kind: 'chose', text: `Approved the plan${title ? `: ${title}` : ''}` }];
		}

		return readAgent(id, call, output, result);
	};

	const readReply = (message: RawMessage): SessionEvent[] => {
		const uuid = readString(message.uuid);
		const events: SessionEvent[] = [];

		for (const [index, block] of getContentBlocks(message).entries()) {
			const item = { type: 'item' as const, id: `${uuid}#${index}`, message: uuid };

			if (block.type === 'text') {
				const raw = readString(block.text);
				const mark = readWorkMark(raw);
				const text = stripWorkMarks(raw);

				if (mark) {
					events.push({ type: 'mark', ...mark });
				}

				if (text.trim()) {
					events.push({
						...item,
						kind: readSpokenTag(text) ? 'said' : 'note',
						text: readShownText(text),
					});
				}
			}

			if (block.type === 'tool_use' && TRACKED_TOOLS.has(readString(block.name))) {
				const name = readString(block.name);
				const input = isRecord(block.input) ? block.input : {};

				calls.set(readString(block.id), { name, input });

				if (AGENT_TOOLS.has(name)) {
					events.push({ ...item, kind: 'agent', text: readString(input.description) });
				}
			}
		}

		return events;
	};

	const readResults = (message: RawMessage): SessionEvent[] => {
		const uuid = readString(message.uuid);

		return getContentBlocks(message)
			.filter((block) => block.type === 'tool_result')
			.flatMap((block) => readResult(block, message.tool_use_result))
			.map((found, index) => ({ type: 'item', id: `${uuid}#${index}`, message: uuid, ...found }));
	};

	const readNotification = (message: RawMessage): SessionEvent[] => {
		const callId = readString(message.tool_use_id);
		const task = helpers.get(callId);

		if (message.subtype !== 'task_notification' || task === undefined) {
			return [];
		}

		helpers.delete(callId);

		const uuid = readString(message.uuid);
		const status = readString((message as { status?: unknown }).status);

		return status === 'completed'
			? [{ type: 'item', id: `${uuid}#0`, kind: 'agent_done', text: task, message: uuid }]
			: [];
	};

	// A turn that began by itself (a helper came back) names no message. From a Claude Code that names
	// them that means it read none; from an older one it says nothing.
	const readTurnEnd = ({ user_message_uuids: uuids }: RawMessage): SessionEvent => {
		namesAnswered ||= Array.isArray(uuids);

		return { type: 'turn_ended', ...(namesAnswered ? { answered: uuids ?? [] } : {}) };
	};

	return (message) => {
		// A helper's own talk is the helper's; what it came to reaches the session as a result
		if (message.parent_tool_use_id) {
			return [];
		}

		switch (message.type) {
			case 'assistant':
				// Claude Code's own line about a failed request, not something the session said
				return (message as { error?: unknown }).error ? [] : readReply(message);

			case 'user':
				return readResults(message);

			case 'system':
				return readNotification(message);

			case 'result':
				return [readTurnEnd(message)];

			case 'conversation_reset':
				return [{ type: 'cleared' }];

			default:
				return [];
		}
	};
};
