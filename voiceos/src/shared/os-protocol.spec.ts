import { describe, expect, it } from 'bun:test';
import {
	type ActionParam,
	type ActionSpec,
	actionParamSchema,
	actionSpecSchema,
	clientMessageSchema,
	dictatedParamOf,
	directParamOf,
	dictationOf,
	MAX_PANE_TEXT,
	unboundVerbatimOf,
	workspaceViewSchema,
} from './os-protocol.js';
import { actionSpec, paneResult } from '../os/rules/test-factories.js';

// Unknown keys are stripped on parse: these fail if a field is dropped from its schema
describe('protocol: optional fields survive the parse', () => {
	it('a verbatim text param → still verbatim', () => {
		expect(actionParamSchema.parse({ type: 'text', verbatim: true })).toEqual({
			type: 'text',
			verbatim: true,
		});
	});
});

describe('protocol: what an action asks for', () => {
	it('said, reply and a question → survive the parse', () => {
		const spec = {
			id: 'new_task',
			label: 'Add a task',
			tool: 'create-task',
			args: {},
			placement: 'replace',
			said: ['new task'],
			reply: 'yes',
			params: { title: { type: 'text', question: 'What should it be called?' } },
		};

		expect(actionSpecSchema.parse(spec)).toMatchObject(spec);
	});

	it('an empty list of phrases → refused: the action could never be asked for', () =>
		expect(actionSpecSchema.safeParse({ said: [] }).success).toBe(false));
});

describe('protocol: report', () => {
	const reportOf = (count: number) => ({
		type: 'report',
		panes: Array.from({ length: count }, (_, i) => ({
			paneId: `p${i}`,
			resultId: `r${i}`,
			result: paneResult(),
		})),
	});

	it.each([
		['no panes → refused', 0, false],
		['one pane → accepted', 1, true],
		['sixteen panes → accepted', 16, true],
		['more than a screen ever shows → refused', 17, false],
	])('%s', (_name, count, ok) => {
		expect(clientMessageSchema.safeParse(reportOf(count)).success).toBe(ok);
	});

	it('a report that carries a redirect → the redirect is dropped: only a load navigates', () => {
		const parsed = clientMessageSchema.parse({
			type: 'report',
			panes: [
				{
					paneId: 'p1',
					resultId: 'r1',
					result: { ...paneResult(), redirect: { tool: 'overview', args: {} } },
				},
			],
		});

		expect(parsed.type === 'report' ? parsed.panes[0]?.result : null).toEqual(paneResult());
	});
});

describe('unboundVerbatimOf', () => {
	const verbatim: ActionParam = { type: 'text', verbatim: true };

	it.each<[string, Record<string, ActionParam>, Record<string, string>, string[]]>([
		['a verbatim text param nothing has set → named', { message: verbatim }, {}, ['message']],
		['already set → not named', { message: verbatim }, { message: 'Ship it' }, []],
		['ordinary text → not named', { message: { type: 'text' } }, {}, []],
		['verbatim: false → not named', { message: { type: 'text', verbatim: false } }, {}, []],
		[
			'mixed → only the unset verbatim ones',
			{ message: verbatim, footer: verbatim, to: { type: 'enum', options: ['ops'] } },
			{ footer: 'Thanks' },
			['message'],
		],
	])('%s', (_name, params, args, expected) => {
		expect(unboundVerbatimOf(actionSpec({ params, args }))).toEqual(expected);
	});
});

describe('dictatedParamOf', () => {
	const dictated: ActionParam = { type: 'text', verbatim: true, dictate: true };

	it.each<[string, Record<string, ActionParam>, Record<string, string>, string | null]>([
		['a dictated text nothing has set → named', { message: dictated }, {}, 'message'],
		['already set (the dictation was sent) → none', { message: dictated }, { message: 'Hi' }, null],
		['verbatim but not dictated → none', { message: { type: 'text', verbatim: true } }, {}, null],
		['dictate without verbatim → none', { message: { type: 'text', dictate: true } }, {}, null],
		[
			'dictated with its own words → named',
			{ message: { type: 'text', verbatim: true, dictate: { start: 'input', send: 'send' } } },
			{},
			'message',
		],
		[
			'dictate false → none',
			{ message: { type: 'text', verbatim: true, dictate: false } },
			{},
			null,
		],
	])('%s', (_name, params, args, expected) => {
		expect(dictatedParamOf(actionSpec({ params, args }))).toBe(expected);
	});
});

describe('directParamOf', () => {
	const params: Record<string, ActionParam> = {
		text: { type: 'text', verbatim: true, direct: true },
	};

	it.each<[string, Partial<ActionSpec>, string | null]>([
		['a text speech goes to → named', { params }, 'text'],
		['already set → none', { params, args: { text: 'Hi' } }, null],
		['behind a confirmation → none: nothing goes unasked', { params, confirm: 'Send it?' }, null],
		['not direct → none', { params: { text: { type: 'text', verbatim: true } } }, null],
	])('%s', (_name, overrides, expected) => {
		expect(directParamOf(actionSpec(overrides))).toBe(expected);
	});
});

describe('dictationOf', () => {
	const DEFAULTS = { start: 'input', send: 'send', cancel: 'cancel' };

	it.each([
		['true → the default words', true, DEFAULTS],
		[
			'its own words → the rest default',
			{ start: 'write', send: 'over' },
			{ start: 'write', send: 'over', cancel: 'cancel' },
		],
		['a blank word → its default', { send: '  ' }, DEFAULTS],
	])('%s', (_name, dictate, words) => {
		const action = actionSpec({ params: { message: { type: 'text', verbatim: true, dictate } } });

		expect(dictationOf(action)).toEqual({ field: 'message', words });
	});
});

describe('a pane text', () => {
	it.each([
		['at the limit → kept', MAX_PANE_TEXT, true],
		['longer → refused', MAX_PANE_TEXT + 1, false],
	])('%s', (_name, length, ok) => {
		const result = paneResult({ text: 'x'.repeat(length) });
		const report = { type: 'report', panes: [{ paneId: 'p1', resultId: 'r1', result }] };

		expect(clientMessageSchema.safeParse(report).success).toBe(ok);
	});
});

describe('workspaceViewSchema', () => {
	it('a view from a server that knows nothing of dictation → read, with no capture', () => {
		const view = workspaceViewSchema.parse({
			groups: [],
			active: null,
			pendingId: null,
			pendingLabel: null,
			canUndo: false,
			historyDepth: 0,
			suggestions: [],
		});

		expect(view.capture).toBeNull();
	});
});
