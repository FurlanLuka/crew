import { describe, expect, it } from 'bun:test';
import type { TurnCaption } from './workspace/session-client.js';
import {
	EMPTY_TURN_LOG,
	TURN_QUIET_MS,
	type TurnLogState,
	type TurnRecord,
	type TurnScreen,
	foldQuiet,
	foldScreen,
	foldTool,
	foldTurn,
	parseCall,
} from './turn-log.js';

const SESSION: TurnScreen = { pane: 'session', isDictating: false };
const DICTATING: TurnScreen = { pane: 'session', isDictating: true };

const frame = (overrides: Partial<TurnCaption>): TurnCaption => ({
	phase: 'listening',
	heard: '',
	reply: '',
	via: 'transcript',
	call: '',
	...overrides,
});

type Step =
	| { turn: Partial<TurnCaption>; screen?: TurnScreen; at?: number }
	| { tool: string; at?: number }
	| { screen: TurnScreen }
	| { quiet: number };

// Runs the steps in order, as use-turn-log.ts feeds them, and gathers what was logged.
const run = (steps: Step[]): TurnRecord[] => {
	let state: TurnLogState = EMPTY_TURN_LOG;
	let now = 0;
	const done: TurnRecord[] = [];

	for (const step of steps) {
		if ('quiet' in step) {
			const result = foldQuiet(state, step.quiet);

			state = result.state;
			done.push(...result.done);
		} else if ('tool' in step) {
			now = step.at ?? now + 100;
			state = foldTool(state, step.tool, now);
		} else if ('turn' in step) {
			now = step.at ?? now + 100;
			const result = foldTurn(state, frame(step.turn), step.screen ?? SESSION, now);

			state = result.state;
			done.push(...result.done);
		} else {
			state = foldScreen(state, step.screen);
		}
	}

	return done;
};

describe('parseCall', () => {
	it('words → the pick and its confidence', () =>
		expect(parseCall('p3.servers 0.83 · jev 145ms')).toEqual({
			pick: 'p3.servers',
			confidence: 0.83,
			code: null,
		}));

	it('a refused click → its code; the fast path → nothing', () => {
		expect(parseCall('MISSING_VALUE')).toEqual({
			pick: null,
			confidence: null,
			code: 'MISSING_VALUE',
		});
		expect(parseCall('')).toEqual({ pick: null, confidence: null, code: null });
	});
});

describe('the turn log', () => {
	it('a command → the tool it ran, the pick, and the pane it was said on, once quiet', () => {
		const heard = 'Open the dev servers.';

		expect(
			run([
				{ turn: { heard: 'Open the' }, at: 0 },
				{ turn: { phase: 'thinking', heard }, at: 900 },
				{ turn: { phase: 'speaking', heard, reply: 'One sec.' } },
				// The client keeps the words heard on a listening frame without any.
				{ turn: { phase: 'listening', heard } },
				{ tool: 'dev-servers' },
				{
					turn: {
						phase: 'speaking',
						heard,
						reply: 'None are running.',
						call: 'p3.servers 0.83 · jev 1ms',
					},
					screen: { pane: 'dev-servers', isDictating: false },
					at: 1500,
				},
				{ turn: { phase: 'idle', heard }, at: 3900 },
				{ quiet: 1500 + TURN_QUIET_MS - 1 },
			]),
		).toEqual([]);

		expect(
			run([
				{ turn: { heard: 'Open the' }, at: 0 },
				{ turn: { phase: 'thinking', heard }, at: 900 },
				{ tool: 'dev-servers' },
				{
					turn: {
						phase: 'speaking',
						heard,
						reply: 'None are running.',
						call: 'p3.servers 0.83 · jev 1ms',
					},
					screen: { pane: 'dev-servers', isDictating: false },
					at: 1500,
				},
				{ turn: { phase: 'idle', heard }, at: 3900 },
				{ quiet: 1500 + TURN_QUIET_MS },
			]),
		).toEqual([
			{
				heard,
				via: 'transcript',
				outcome: 'dev-servers',
				pick: 'p3.servers',
				confidence: 0.83,
				pane: 'session',
				dictating: false,
			},
		]);
	});

	it("the fast path runs the tool before the turn → still that turn's, ended by the next words", () => {
		const [record] = run([
			{ turn: { heard: 'Show me the dev servers.' }, at: 0 },
			{ tool: 'dev-servers', at: 800 },
			{
				turn: { phase: 'speaking', heard: 'Show me the dev servers.', reply: 'Not running.' },
				screen: { pane: 'dev-servers', isDictating: false },
				at: 1300,
			},
			{ turn: { heard: 'Go' }, at: 5000 },
		]);

		expect(record).toMatchObject({ outcome: 'dev-servers', pick: null, pane: 'session' });
	});

	it('a tool from long before the words → not theirs', () => {
		const [record] = run([
			{ tool: 'session', at: 0 },
			{ turn: { phase: 'speaking', heard: 'Close this.', call: 'builtin.close 0.96' }, at: 9000 },
			{ quiet: 9000 + TURN_QUIET_MS },
		]);

		expect(record).toMatchObject({
			outcome: 'builtin.close',
			pick: 'builtin.close',
			confidence: 0.96,
		});
	});

	it('"did you mean" → asked, with the pick it doubted', () => {
		const [record] = run([
			{ turn: { phase: 'thinking', heard: 'Show tasks.' } },
			{
				turn: {
					phase: 'speaking',
					heard: 'Show tasks.',
					reply: 'Did you mean: Show all tasks?',
					call: 'root.tasks 0.51 · jev 1ms',
				},
			},
			{ turn: { phase: 'thinking', heard: 'Show the tasks.' } },
		]);

		expect(record).toMatchObject({
			heard: 'Show tasks.',
			outcome: 'asked did you mean',
			pick: 'root.tasks',
			confidence: 0.51,
		});
	});

	it.each<[string, Step[]]>([
		[
			'sent',
			[{ tool: 'send-words' }, { turn: { phase: 'idle', call: 'p1.send 0.97 · jev 140ms' } }],
		],
		['refused', [{ turn: { phase: 'idle', call: 'p1.send 0.97 · jev 140ms' } }]],
		['still on their way when the turn goes quiet', [{ quiet: 60_000 }]],
		['never understood', [{ turn: { phase: 'speaking', reply: 'Try again.' } }, { quiet: 60_000 }]],
	])('words said to a session, %s → their length only', (_name, steps) => {
		const [record] = run([
			{ turn: { phase: 'thinking', heard: 'the cart totals are wrong' } },
			...steps,
		]);

		expect(record).toMatchObject({ heardLength: 25 });
		expect(record).not.toHaveProperty('heard');
	});

	it('other words heard while the first still ran → lengths only: the pick may not be theirs', () => {
		const [record] = run([
			{ turn: { phase: 'thinking', heard: 'open signals' } },
			{ tool: 'session' },
			{ turn: { phase: 'thinking', heard: 'the cart totals are wrong' } },
			{ turn: { phase: 'speaking', reply: 'Here.', call: 'root.signals 0.97 · jev 140ms' } },
			{ quiet: 60_000 },
		]);

		expect(record).not.toHaveProperty('heard');
	});

	it('"dictation" opening a dictation → its length only, never the words', () => {
		const records = run([
			{ turn: { phase: 'thinking', heard: 'Dictation, run the tests.' } },
			{ screen: DICTATING },
			{ turn: { phase: 'idle' }, screen: DICTATING },
		]);

		expect(records).toEqual([
			{
				heardLength: 25,
				via: 'transcript',
				outcome: 'dictate',
				pick: null,
				confidence: null,
				pane: 'session',
				dictating: true,
			},
		]);
	});

	it('words said into an open dictation, then cancel → lengths only, the last one closing it', () => {
		const records = run([
			{ turn: { heard: 'the cart' }, screen: DICTATING },
			{ turn: { phase: 'thinking', heard: 'the cart totals are wrong' }, screen: DICTATING },
			{ turn: { phase: 'idle' }, screen: DICTATING },
			{ turn: { phase: 'thinking', heard: 'Cancel.' }, screen: DICTATING },
			{ screen: SESSION },
			{ turn: { phase: 'speaking', heard: 'Cancel.', reply: 'Cancelled.' } },
			{ quiet: 100_000 },
		]);

		expect(records.map((each) => [each.outcome, each.heardLength, each.heard])).toEqual([
			['dictate', 25, undefined],
			['dictation closed', 7, undefined],
		]);
	});

	it('"send" in a dictation → the mutation it ran, still no words', () => {
		const [record] = run([
			{ turn: { phase: 'thinking', heard: 'Send.' }, screen: DICTATING },
			{ screen: SESSION },
			{ tool: 'send-words' },
			{ turn: { phase: 'speaking', heard: 'Send.', reply: 'Sent.' } },
			{ quiet: 100_000 },
		]);

		expect(record).toMatchObject({ outcome: 'send-words', heardLength: 5, dictating: true });
		expect(record).not.toHaveProperty('heard');
	});

	it('the holding line before thinking → one turn; a click after it → its own, with its tool', () => {
		const records = run([
			{ turn: { phase: 'speaking', heard: ' Allow.', reply: 'One moment.' }, at: 0 },
			{ turn: { phase: 'thinking', heard: 'Allow.' }, at: 800 },
			{ tool: 'answer-ask', at: 820 },
			{
				turn: { phase: 'speaking', heard: 'Allow.', reply: 'Allowed.', call: 'p3.allow 1.00' },
				at: 1300,
			},
			{ tool: 'workstream-tasks', at: 5000 },
			{ turn: { phase: 'speaking', via: 'click', heard: 'Show the tasks' }, at: 5100 },
			{ quiet: 100_000 },
		]);

		expect(records.map((each) => [each.heard, each.outcome, each.pick])).toEqual([
			['Allow.', 'answer-ask', 'p3.allow'],
			['Show the tasks', 'workstream-tasks', null],
		]);
	});

	it('a refused click → its code', () => {
		const [record] = run([
			{ turn: { phase: 'speaking', via: 'click', heard: 'send', call: 'MISSING_VALUE' } },
			{ quiet: 100_000 },
		]);

		expect(record).toMatchObject({ via: 'click', outcome: 'refused MISSING_VALUE', heard: 'send' });
	});

	it('a question answered without a tool → answered; nothing picked → nothing', () => {
		const records = run([
			{
				turn: { phase: 'speaking', heard: 'Which branch?', reply: 'main', call: 'p3.session 0.9' },
			},
			{ turn: { phase: 'thinking', heard: 'Hmm.' } },
			{ turn: { phase: 'idle' } },
		]);

		expect(records.map((each) => each.outcome)).toEqual(['answered', 'nothing']);
	});
});
