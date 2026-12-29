import { describe, expect, it } from 'bun:test';
import type { RawMessage } from '../sessions/events.js';
import { createSessionReader } from './read-events.js';

const reply = (...content: Record<string, unknown>[]): RawMessage => ({
	type: 'assistant',
	uuid: 'a1',
	message: { content },
});

interface AnsweredParams {
	name: string;
	input: Record<string, unknown>;
	output?: string;
	result?: unknown;
	isError?: boolean;
}

const answered = ({ name, input, output = '', result, isError }: AnsweredParams): RawMessage[] => [
	reply({ type: 'tool_use', id: 't1', name, input }),
	{
		type: 'user',
		uuid: 'u1',
		message: {
			content: [{ type: 'tool_result', tool_use_id: 't1', content: output, is_error: isError }],
		},
		tool_use_result: result,
	},
];

const read = (messages: RawMessage[]) => messages.flatMap(createSessionReader());

const itemsOf = (messages: RawMessage[]) =>
	read(messages).flatMap((event) => (event.type === 'item' ? [[event.kind, event.text]] : []));

describe('createSessionReader', () => {
	it('a marked reply → its mark, then what it said as the page shows it', () => {
		const text = '<spoken>Alerts work.</spoken>\n<work is="new" title="Phone alerts"/>\n\nMore.';

		expect(read([reply({ type: 'text', text })])).toEqual([
			{ type: 'mark', is: 'new', title: 'Phone alerts' },
			{ type: 'item', id: 'a1#0', kind: 'said', text: 'Alerts work.\n\nMore.', message: 'a1' },
		]);
	});

	it('text with no spoken line → a note', () => {
		expect(itemsOf([reply({ type: 'text', text: 'Reading the reducer.' })])).toEqual([
			['note', 'Reading the reducer.'],
		]);
	});

	it.each<[string, AnsweredParams, string[][]]>([
		[
			'a commit',
			{ name: 'Bash', input: { command: 'git commit -qm "Retry button"' }, result: {} },
			[['commit', 'Retry button']],
		],
		[
			'a commit that failed → nothing',
			{ name: 'Bash', input: { command: 'git commit -qm "Retry"' }, isError: true },
			[],
		],
		[
			'a command sent to the background → nothing yet',
			{
				name: 'Bash',
				input: { command: 'git commit -qm "Retry"' },
				result: { backgroundTaskId: 'b1' },
			},
			[],
		],
		[
			'a merge that had been done before → nothing',
			{
				name: 'Bash',
				input: { command: 'gh pr merge 12' },
				result: { gitOperation: { pr: { number: 12, action: 'merged', changed: false } } },
			},
			[],
		],
		[
			'an answered question',
			{
				name: 'AskUserQuestion',
				input: {},
				result: { answers: { 'Which one?': 'The first' } },
			},
			[['chose', 'Which one?\nThe first']],
		],
		[
			'an approved plan → its title',
			{ name: 'ExitPlanMode', input: { plan: '# Phone alerts\n\nWhat' } },
			[['chose', 'Approved the plan: Phone alerts']],
		],
		[
			'a refused plan → nothing',
			{ name: 'ExitPlanMode', input: { plan: '# X' }, isError: true },
			[],
		],
		[
			'a helper that reported',
			{ name: 'Agent', input: { description: 'Review the change' }, output: 'No bugs.' },
			[
				['agent', 'Review the change'],
				['agent_done', 'Review the change: No bugs.'],
			],
		],
		['any other tool → nothing', { name: 'Read', input: { file_path: 'a.ts' }, output: 'x' }, []],
	])('%s', (_, params, items) => {
		expect(itemsOf(answered(params))).toEqual(items);
	});

	it('a pull request keeps its title for the merge', () => {
		const pr = (command: string, action: string) =>
			answered({
				name: 'Bash',
				input: { command },
				result: { gitOperation: { pr: { number: 12, action } } },
			});

		expect(
			itemsOf([
				...pr('gh pr create --title "Phone alerts" --body x', 'created'),
				...pr('gh pr edit 12 --title y', 'edited'),
				...pr('gh pr merge 12 --merge', 'merged'),
			]),
		).toEqual([
			['pr', '#12 Phone alerts'],
			['merged', '#12 Phone alerts'],
		]);
	});

	it('a helper in the background → done when it is, once', () => {
		const done: RawMessage & { status: string } = {
			type: 'system',
			subtype: 'task_notification',
			tool_use_id: 't1',
			uuid: 's1',
			status: 'completed',
		};

		expect(
			itemsOf([
				...answered({
					name: 'Agent',
					input: { description: 'Review' },
					result: { status: 'async_launched' },
				}),
				done,
				done,
			]),
		).toEqual([
			['agent', 'Review'],
			['agent_done', 'Review'],
		]);
	});

	it("a turn's end names what it answered: none once Claude Code is known to say, else unknown", () => {
		expect(
			read([
				{ type: 'result' },
				{ type: 'result', user_message_uuids: ['m1'] },
				{ type: 'result' },
				{ type: 'conversation_reset' },
			]),
		).toEqual([
			{ type: 'turn_ended' },
			{ type: 'turn_ended', answered: ['m1'] },
			{ type: 'turn_ended', answered: [] },
			{ type: 'cleared' },
		]);
	});

	it("a helper's own talk and a failed request's line → nothing", () => {
		const text = { type: 'text', text: 'x' };

		expect(
			read([
				{ ...reply(text), parent_tool_use_id: 't9' },
				{ ...reply(text), error: 'rate_limit' } as RawMessage,
			]),
		).toEqual([]);
	});
});
