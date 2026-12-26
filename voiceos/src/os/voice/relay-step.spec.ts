import { describe, expect, it } from 'bun:test';
import {
	type EarlyResult,
	EMPTY_RELAY,
	type RelayEffect,
	type RelayEvent,
	relayStep,
} from './relay-step.js';

const ADMINS = 'show me the admins';
/** The same request as Omnio writes it once finished */
const SAID = 'Show me the admins.';

const run = (events: RelayEvent[]): RelayEffect[] => {
	let state = EMPTY_RELAY;

	return events.flatMap((event) => {
		const step = relayStep(state, event);

		state = step.state;

		return step.effects;
	});
};

const message = (turnId: string, text = ADMINS): RelayEvent => ({
	type: 'user_message',
	text,
	turnId,
	isDictated: false,
});
const call = (callId: string, turnId: string, request = 'show admins'): RelayEvent => ({
	type: 'tool_call',
	callId,
	request,
	turnId,
	isAhead: false,
});
/** A call that came while its words were still being heard */
const callAhead = (callId: string, turnId: string, request = SAID): RelayEvent => ({
	type: 'tool_call',
	callId,
	request,
	turnId,
	isAhead: true,
});
const early = (turnId: string, text = SAID): RelayEvent => ({
	type: 'early_started',
	turnId,
	text,
});
const finished = (turnId: string, result: EarlyResult): RelayEvent => ({
	type: 'early_finished',
	turnId,
	result,
});

const start = (turnId: string, text: string): RelayEffect => ({
	type: 'start_turn',
	turnId,
	text,
	source: 'transcript',
});
const startOwn = (turnId: string, text: string): RelayEffect => ({
	type: 'start_turn',
	turnId,
	text,
	source: 'model_request',
});
const answer = (callId: string, turnId: string): RelayEffect => ({
	type: 'answer_call',
	callId,
	turnId,
});
const cached = (callId: string, turnId: string): RelayEffect => ({
	type: 'answer_cached',
	callId,
	turnId,
});

describe('relayStep', () => {
	it.each<[string, RelayEvent[], RelayEffect[]]>([
		[
			'a message, then its tool call → one run on the message; the call waits for it',
			[message('t1'), call('c1', 't2')],
			[start('t1', ADMINS), answer('c1', 't1')],
		],
		[
			'a tool call with no message → a run on its request',
			[call('c1', 't1', 'disable him')],
			[startOwn('t1', 'disable him'), answer('c1', 't1')],
		],
		[
			'a second call for the same turn → the cached outcome, never a second run',
			[message('t1'), call('c1', 't2'), call('c2', 't3')],
			[start('t1', ADMINS), answer('c1', 't1'), cached('c2', 't1')],
		],
		[
			'a click between calls → the next call is a fresh run, not a repeat',
			[message('t1'), call('c1', 't2'), { type: 'event_sent' }, call('c2', 't3', 'close it')],
			[start('t1', ADMINS), answer('c1', 't1'), startOwn('t3', 'close it'), answer('c2', 't3')],
		],
		[
			'news after a message Omnio never called the tool for → the next call is its own run',
			[message('t1', 'hi'), { type: 'announce_sent' }, call('c1', 't2', 'open the new user')],
			[start('t1', 'hi'), startOwn('t2', 'open the new user'), answer('c1', 't2')],
		],
		[
			'news, then a retry of a request held past its hold → the cached turn, never a second run',
			[
				message('t1', 'create user Bob'),
				call('c1', 'x', 'create user Bob'),
				{ type: 'announce_sent' },
				call('c2', 'y', 'create user Bob'),
			],
			[start('t1', 'create user Bob'), answer('c1', 't1'), cached('c2', 't1')],
		],
		[
			'a new message after an answered one → a new run',
			[message('t1'), call('c1', 'x'), message('t2', 'next page'), call('c2', 'y')],
			[start('t1', ADMINS), answer('c1', 't1'), start('t2', 'next page'), answer('c2', 't2')],
		],
		[
			'a second call with another request → its own turn, not the first answer',
			[
				message('t1', 'show the admins and then open Chen'),
				call('c1', 'x', 'show the admins'),
				call('c2', 't3', 'open Chen Wei'),
			],
			[
				start('t1', 'show the admins and then open Chen'),
				answer('c1', 't1'),
				startOwn('t3', 'open Chen Wei'),
				answer('c2', 't3'),
			],
		],
	])('%s', (_name, events, effects) => {
		expect(run(events)).toEqual(effects);
	});
});

describe('relayStep: early turns', () => {
	it('the same final words after it acted → nothing starts; the call is answered from it', () => {
		const effects = run([
			early('e1'),
			finished('e1', 'acted'),
			message('t2'),
			call('c1', 't3', ADMINS),
		]);

		expect(effects).toEqual([answer('c1', 'e1')]);
	});

	it('a kept decision → runs as the final words’ turn', () => {
		const effects = run([
			early('e1'),
			finished('e1', 'kept'),
			message('t2', SAID),
			call('c1', 't3', SAID),
		]);

		expect(effects).toEqual([
			{ type: 'run_kept', turnId: 't2', earlyTurnId: 'e1', text: SAID },
			answer('c1', 't2'),
		]);
	});

	it.each<[EarlyResult, RelayEffect]>([
		['acted', { type: 'resolve_with_early', turnId: 't2', earlyTurnId: 'e1' }],
		['kept', { type: 'run_kept', turnId: 't2', earlyTurnId: 'e1', text: SAID }],
		['dropped', start('t2', SAID)],
	])('final words while it runs, and it ends %s → they wait, then take that', (result, settled) => {
		const effects = run([
			early('e1'),
			message('t2', SAID),
			call('c1', 't3', SAID),
			finished('e1', result),
		]);

		expect(effects).toEqual([{ type: 'claim', turnId: 't2' }, answer('c1', 't2'), settled]);
	});

	it('other final words → the early turn goes, the full request runs', () => {
		const text = 'Show me the admins in sales.';
		const effects = run([
			early('e1'),
			finished('e1', 'acted'),
			{ type: 'early_told', turnId: 'e1' },
			message('t2', text),
		]);

		expect(effects).toEqual([
			{ type: 'drop_early', earlyTurnId: 'e1', turnId: 't2', text, hasActed: true, isTold: true },
			start('t2', text),
		]);
	});

	it('a dropped one → the final words run on their own', () => {
		expect(run([early('e1'), finished('e1', 'dropped'), message('t2', SAID)])).toEqual([
			start('t2', SAID),
		]);
	});

	it('a late call for the last request, once an early turn started → still that request’s turn', () => {
		const create = 'create user Ana';
		const effects = run([
			message('t1', create),
			early('e2', 'Next page.'),
			call('c1', 't3', create),
		]);

		expect(effects).toEqual([start('t1', create), answer('c1', 't1')]);
	});

	it('a confirmed request overtaken by a newer one, its early turn empty → not run again', () => {
		const effects = run([
			early('e1'),
			message('t2', SAID),
			message('t3', 'Next page.'),
			finished('e1', 'dropped'),
		]);

		expect(effects).toEqual([
			{ type: 'claim', turnId: 't2' },
			start('t3', 'Next page.'),
			{ type: 'drop_claim', turnId: 't2', earlyTurnId: 'e1' },
		]);
	});

	it.each<EarlyResult>(['kept', 'acted'])(
		'a call ahead of the final words, the early turn %s → it is let go, so nothing runs twice',
		(result) => {
			const effects = run([
				early('e1'),
				finished('e1', result),
				call('c1', 't2', SAID),
				message('t3', SAID),
			]);

			expect(effects[0]?.type).toBe('drop_early');
			expect(effects.some((e) => e.type === 'run_kept')).toBe(false);
		},
	);
});

describe('relayStep: a tool call that comes ahead of its words', () => {
	const ranFirst = [{ ...startOwn('t1', SAID), isAhead: true as const }, answer('c1', 't1')];

	it('it worked, then its words → nothing runs again; asked once more it is the same turn', () => {
		expect(
			run([callAhead('c1', 't1'), finished('t1', 'acted'), message('t2'), callAhead('c2', 't3')]),
		).toEqual([...ranFirst, { type: 'answer_cached', callId: 'c2', turnId: 't1' }]);
	});

	it('asked again in Omnio’s own punctuation → still the same turn', () => {
		expect(
			run([
				callAhead('c1', 't1'),
				finished('t1', 'acted'),
				message('t2'),
				call('c2', 't3', 'show me the ADMINS'),
			]).at(-1),
		).toEqual({ type: 'answer_cached', callId: 'c2', turnId: 't1' });
	});

	it('its words while it still runs → they wait for it and take its outcome', () => {
		expect(run([callAhead('c1', 't1'), message('t2'), finished('t1', 'acted')])).toEqual([
			...ranFirst,
			{ type: 'claim', turnId: 't2' },
			{ type: 'resolve_with_early', turnId: 't2', earlyTurnId: 't1' },
		]);
	});

	it.each<[string, RelayEvent[]]>([
		['before its words', [finished('t1', 'dropped'), message('t2')]],
		['after them', [message('t2'), finished('t1', 'dropped')]],
	])('it was refused, %s → the words run, and the next call is about them', (_name, events) => {
		const effects = run([callAhead('c1', 't1'), ...events, call('c2', 't3', 'whatever')]);

		expect(effects.flatMap((e) => (e.type === 'start_turn' ? [e.text] : []))).toEqual([
			SAID,
			ADMINS,
		]);
		expect(effects.at(-1)).toEqual(answer('c2', 't2'));
	});

	it('other words → they run on their own', () => {
		expect(
			run([callAhead('c1', 't1'), finished('t1', 'acted'), message('t2', 'Next page.')]),
		).toEqual([...ranFirst, start('t2', 'Next page.')]);
	});

	it('words for a dictation → always taken, whatever ran', () => {
		expect(
			run([
				callAhead('c1', 't1'),
				finished('t1', 'acted'),
				{ type: 'user_message', text: SAID, turnId: 't2', isDictated: true },
			]),
		).toEqual([...ranFirst, start('t2', SAID)]);
	});

	it('nothing was being heard → the same words said later are a new request', () => {
		expect(run([call('c1', 't1', SAID), message('t2', SAID)])).toEqual([
			startOwn('t1', SAID),
			answer('c1', 't1'),
			start('t2', SAID),
		]);
	});

	const told = (turnId: string, request: string): RelayEvent => ({
		type: 'turn_told',
		turnId,
		request,
	});

	it('a turn told by event, then a late call for it → its answer, not a second run', () => {
		expect(run([message('t1'), told('t1', ADMINS), callAhead('c1', 't2')])).toEqual([
			start('t1', ADMINS),
			answer('c1', 't1'),
		]);
	});

	it('a turn told by event, then its words said again → a new run', () => {
		expect(
			run([
				message('t1', SAID),
				told('t1', SAID),
				{
					type: 'tool_call',
					callId: 'c1',
					request: SAID,
					turnId: 't2',
					isAhead: true,
					heard: 'show me',
				},
			]).at(-1),
		).toEqual(answer('c1', 't2'));
	});

	it('a turn told by event, then a call for other words → its own turn', () => {
		const theirs = { ...startOwn('t2', 'Disable Kofi'), isAhead: true as const };

		expect(run([message('t1'), told('t1', ADMINS), callAhead('c1', 't2', 'Disable Kofi')])).toEqual(
			[start('t1', ADMINS), theirs, answer('c1', 't2')],
		);
	});

	it('an early turn told and confirmed by its final words, then a call for other words → its own turn', () => {
		expect(
			run([
				early('t1'),
				finished('t1', 'acted'),
				{ type: 'early_told', turnId: 't1' },
				message('t2'),
				callAhead('c1', 't3', 'Disable Kofi'),
			]).at(-1),
		).toEqual(answer('c1', 't3'));
	});

	it.each<[string, string, RelayEffect]>([
		['other words', 'and then', cached('c2', 't1')],
		['nothing yet', '', cached('c2', 't1')],
		['its first words', 'show me', answer('c2', 't3')],
	])('news, then the same request while hearing %s', (_name, heard, last) => {
		expect(
			run([
				message('t1'),
				call('c1', 't2', SAID),
				{ type: 'announce_sent' },
				{ type: 'tool_call', callId: 'c2', request: SAID, turnId: 't3', isAhead: true, heard },
			]).at(-1),
		).toEqual(last);
	});
});
