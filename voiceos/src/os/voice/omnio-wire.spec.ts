import { describe, expect, it } from 'bun:test';
import type { Screen } from '../rules/view.js';
import {
	compactScreen,
	type OmnioFrame,
	omnioFrameOf,
	requestOf,
	TOOL_SCREEN_LIMIT,
	toToolResult,
} from './omnio-wire.js';
import { done, needsConfirmation, refused } from '../session/outcome.js';

const screen = (overrides: Partial<Screen> = {}): Screen => ({
	centre: [{ pane: 'Admins', active: true, context: { rows: ['Kofi', 'Ana'] } }],
	orbit: ['Overview'],
	pendingConfirmation: null,
	...overrides,
});
const rows = (n: number, width = 10) =>
	Array.from({ length: n }, (_, i) => `${i}`.padEnd(width, 'x'));

describe('compactScreen', () => {
	it.each<[string, Screen, number, (out: unknown) => void]>([
		['fits → all of it', screen(), 3900, (out) => expect(out).toEqual(screen())],
		[
			'long lists → trimmed to four and a marker',
			screen({ centre: [{ pane: 'Admins', active: true, context: { rows: rows(400) } }] }),
			3900,
			(out) =>
				expect(out).toEqual(
					screen({
						centre: [{ pane: 'Admins', active: true, context: { rows: [...rows(4), '…'] } }],
					}),
				),
		],
		[
			'what went on is too long → only its newest two lines, the rest untouched',
			screen({
				centre: [
					{
						pane: 'store-front',
						active: true,
						context: { rows: rows(6) },
						observed: rows(8, 300),
					},
				],
			}),
			1500,
			(out) =>
				expect(out).toEqual(
					screen({
						centre: [
							{
								pane: 'store-front',
								active: true,
								context: { rows: rows(6) },
								observed: rows(8, 300).slice(-2),
							},
						],
					}),
				),
		],
		[
			'a huge context with no lists → pane titles, the orbit and the confirmation',
			screen({
				centre: [
					{ pane: 'Admins', active: true, stale: true, context: { blob: 'x'.repeat(5000) } },
				],
				pendingConfirmation: 'Disable Kofi?',
			}),
			3900,
			(out) =>
				expect(out).toEqual({
					truncated: true,
					centre: [{ pane: 'Admins', active: true, stale: true }],
					orbit: ['Overview'],
					pendingConfirmation: 'Disable Kofi?',
				}),
		],
		[
			'even the titles are too long → shortened titles without the orbit',
			screen({
				centre: [{ pane: 'A'.repeat(200), active: true, context: {} }],
				orbit: rows(100, 40),
			}),
			400,
			(out) =>
				expect(out).toEqual({
					truncated: true,
					centre: [{ pane: `${'A'.repeat(59)}…`, active: true }],
					pendingConfirmation: null,
				}),
		],
		[
			'nothing fits → just the marker',
			screen({ centre: rows(50).map((pane) => ({ pane, active: false, context: {} })) }),
			60,
			(out) => expect(out).toEqual({ truncated: true }),
		],
	])('%s', (_name, input, limit, check) => {
		const json = compactScreen(input, limit);

		expect(json.length).toBeLessThanOrEqual(limit);
		check(JSON.parse(json));
	});
});

describe('toToolResult', () => {
	it.each<[string, Parameters<typeof toToolResult>[0], Record<string, unknown>]>([
		[
			'done → done with its speech',
			done('Here are the admins.'),
			{ done: true, speech: 'Here are the admins.' },
		],
		[
			'waiting for a yes → not done, the question to ask',
			needsConfirmation('Disable Kofi?'),
			{ done: false, speech: 'Disable Kofi?', ask: 'Disable Kofi?', needs_confirmation: true },
		],
		[
			'refused → not done, with the reason',
			refused('STALE_ACTION', 'That changed.'),
			{ done: false, speech: 'That changed.', reason: 'STALE_ACTION' },
		],
	])('%s, and the screen beside it', (_name, outcome, expected) => {
		expect(JSON.parse(toToolResult(outcome, screen()))).toEqual({ ...expected, screen: screen() });
	});

	it('a huge screen → the result still parses, its screen within the tool limit', () => {
		const huge = screen({
			centre: [{ pane: 'Admins', active: true, context: { blob: 'x'.repeat(9000) } }],
		});

		const result = JSON.parse(toToolResult(done('Here.'), huge));

		expect(JSON.stringify(result.screen).length).toBeLessThanOrEqual(TOOL_SCREEN_LIMIT);
		expect(result.screen.truncated).toBe(true);
	});

	it('no screen (it could not be read) → the outcome alone', () => {
		expect(JSON.parse(toToolResult(refused('TURN_FAILED', 'Something went wrong.'), null))).toEqual(
			{
				done: false,
				speech: 'Something went wrong.',
				reason: 'TURN_FAILED',
			},
		);
	});
});

describe('omnioFrameOf', () => {
	it.each<[string, string, OmnioFrame]>([
		[
			'a tool call → read',
			'{"type":"tool_call","call_id":"c1","arguments":{"request":"hi"}}',
			{
				kind: 'message',
				message: { type: 'tool_call', call_id: 'c1', arguments: { request: 'hi' } },
			},
		],
		[
			'audio without an index → index 0, not dropped',
			'{"type":"message_audio","audio":"AAA"}',
			{ kind: 'message', message: { type: 'message_audio', message_index: 0, audio: 'AAA' } },
		],
		[
			'a type the relay has no use for → other',
			'{"type":"session_stats","n":3}',
			{ kind: 'other', type: 'session_stats' },
		],
		['not JSON → unreadable', '{"type": broken', { kind: 'unreadable' }],
		['JSON without a type → unreadable', '[1,2]', { kind: 'unreadable' }],
	])('%s', (_name, data, frame) => {
		expect(omnioFrameOf(data)).toEqual(frame);
	});
});

describe('requestOf', () => {
	it.each<[string, unknown, string]>([
		['an object → its request', { request: 'show me the admins' }, 'show me the admins'],
		['a JSON string → its request', '{"request":"open it"}', 'open it'],
		['a request that is not text → empty', { request: 3 }, ''],
		['not JSON → empty', '{request', ''],
	])('%s', (_name, args, request) => {
		expect(requestOf(args)).toBe(request);
	});
});

describe('omnioFrameOf: the names Omnio moved to', () => {
	it.each<[Record<string, unknown>, Record<string, unknown>]>([
		[
			{ type: 'user_input', text: 'hello', typed: false },
			{ type: 'user_message', text: 'hello' },
		],
		[
			{ type: 'agent_output_audio', output_index: 2, audio: 'AA==' },
			{ type: 'message_audio', message_index: 2, audio: 'AA==' },
		],
		[
			{ type: 'agent_output_text_end', output_index: 2, text: 'Done.' },
			{ type: 'message_text_end', text: 'Done.' },
		],
		[
			{ type: 'agent_output_end', output_index: 2 },
			{ type: 'message_end', message_index: 2 },
		],
		[
			{ type: 'agent_output_cancel', output_index: 2 },
			{ type: 'message_cancel', message_index: 2 },
		],
	])('%j → %j', (sent, read) => {
		expect(omnioFrameOf(JSON.stringify(sent))).toEqual({
			kind: 'message',
			message: read,
		} as unknown as OmnioFrame);
	});
});
