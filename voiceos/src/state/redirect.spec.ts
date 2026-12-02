import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { permissionAsk, REF, run, runningSession } from '../../test/support/reduce.js';

const REDIRECT = 'by the way, can we fix the login bug first?';

const askOf = (state: State) => state.asks.find((ask) => ask.kind === 'redirect');
const queueOf = (state: State) => state.sessions[REF]?.queue.map((message) => message.text);

// Typed "by the way" on a working session goes aside; a fork that finds it changes the work holds it
// as a redirect: the only way one opens now.
const holdOn = (start: State, at = 1000) => {
	const asked = run([{ type: 'send', ref: REF, text: REDIRECT, aside: true }], { start, at }).state;
	const aside = asked.sessions[REF]?.stream.find((item) => item.kind === 'aside');

	return run(
		[
			{
				type: 'aside_settled',
				ref: REF,
				itemId: aside?.id ?? '',
				question: REDIRECT,
				status: 'queued',
				answer: null,
				isChangingWork: true,
			},
		],
		{ start: asked, at: at + 10 },
	);
};

const held = () => holdOn(runningSession());
const answer = (state: State, isApproved: boolean, message?: string, at = 2000) =>
	run(
		[
			{
				type: 'answer_redirect',
				askId: askOf(state)?.id ?? '',
				isApproved,
				...(message ? { message } : {}),
			},
		],
		{ start: state, at },
	);

describe('a redirect to a working session', () => {
	it('asks first: held with its lapse timer, nothing queued yet', () => {
		const { state, effects } = held();

		expect(askOf(state)).toMatchObject({ text: REDIRECT });
		expect(effects).toEqual([{ type: 'expire_command', askId: expect.any(String) }]);
		expect(queueOf(state)).toEqual([]);
	});

	it('yes → the running work is cut and the redirect goes first', () => {
		const { state, effects } = answer(held().state, true);

		expect(askOf(state)).toBeUndefined();
		expect(state.sessions[REF]?.queue[0]).toMatchObject({ text: REDIRECT });
		expect(effects).toEqual([{ type: 'worker_interrupt', ref: REF }]);
	});

	it('yes with words → they join the instruction', () =>
		expect(queueOf(answer(held().state, true, 'And use staging.').state)).toEqual([
			`${REDIRECT} And use staging.`,
		]));

	it('a bare no, or no answer in time → after the current work, with a notice', () => {
		const no = answer(held().state, false);
		const lapsed = run([{ type: 'command_expired', askId: askOf(held().state)?.id ?? '' }], {
			start: held().state,
		});

		for (const result of [no, lapsed]) {
			expect(queueOf(result.state)).toEqual([REDIRECT]);
			expect(askOf(result.state)).toBeUndefined();
			expect(result.state.sessions[REF]?.stream.at(-1)).toMatchObject({
				kind: 'notice',
				text: 'Not switched: it goes after the current work.',
			});
		}
	});

	it('"no, do X instead" → the redirect is dropped and only X goes', () => {
		const { state } = answer(held().state, false, 'Run the seed script instead.');

		expect(queueOf(state)).toEqual(['Run the seed script instead.']);
	});

	it('a permission opening → the redirect goes after the work, the permission waits', () => {
		const { state } = run([{ type: 'ask_opened', ask: permissionAsk('p1') }], {
			start: held().state,
		});

		expect(queueOf(state)).toEqual([REDIRECT]);
		expect(state.asks.map((ask) => ask.id)).toEqual(['p1']);
	});

	it('other words → the redirect is kept for after, and the words follow it', () => {
		const { state } = run([{ type: 'send', ref: REF, text: 'also run the linter' }], {
			start: held().state,
		});

		expect(queueOf(state)).toEqual([REDIRECT, 'also run the linter']);
		expect(askOf(state)).toBeUndefined();
	});

	it('a /clear typed while it waits → the redirect kept for after, the /clear held instead', () => {
		const { state } = run([{ type: 'send', ref: REF, text: '/clear' }], { start: held().state });

		expect(queueOf(state)).toEqual([REDIRECT]);
		expect(state.asks.map((ask) => ask.kind)).toEqual(['command']);
	});

	it('the work it asked about ends first → the redirect goes next, ahead of the queue', () => {
		const queuedBehind = run([{ type: 'send', ref: REF, text: 'then the tests' }], {
			start: runningSession(),
		}).state;
		const waiting = holdOn(queuedBehind).state;
		const ended = run([{ type: 'turn_ended', ref: REF, costUsd: 0, text: 'Refactored.' }], {
			start: waiting,
		});
		const late = answer(ended.state, true, undefined, 3000);

		expect(ended.effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', text: REDIRECT }),
		);
		expect(queueOf(ended.state)).toEqual(['then the tests']);
		expect(late.effects).toEqual([]);
	});

	it('the worker exits (clean or crashed) → kept for the next start, no restart', () => {
		for (const error of [null, 'exit 1']) {
			const { state, effects } = run([{ type: 'worker_exited', ref: REF, error }], {
				start: held().state,
			});

			expect(queueOf(state)).toContain(REDIRECT);
			expect(effects.some((effect) => effect.type === 'worker_start')).toBe(false);
		}
	});

	it('stopped or interrupted by the developer → dropped with the work', () => {
		for (const input of [
			{ type: 'interrupt', ref: REF },
			{ type: 'deactivate', ref: REF },
		] as Input[]) {
			const { state } = run([input], { start: held().state });

			expect(askOf(state)).toBeUndefined();
			expect(queueOf(state)).toEqual([]);
		}
	});

	it('a late lapse after it closed, or a yes too late → no second delivery, no switch', () => {
		const switched = answer(held().state, true);
		const lapseAfter = run([{ type: 'command_expired', askId: askOf(held().state)?.id ?? '' }], {
			start: switched.state,
		});
		const tooLate = answer(held().state, true, undefined, 1010 + 2 * 60_000 + 1);

		expect(lapseAfter.effects).toEqual([]);
		expect(queueOf(lapseAfter.state)).toEqual(queueOf(switched.state));
		expect(tooLate.effects.some((effect) => effect.type === 'worker_interrupt')).toBe(false);
		expect(queueOf(tooLate.state)).toEqual([REDIRECT]);
	});

	it('a turn the session started on its own (none recorded) → a yes still switches', () => {
		const selfStarted = run([{ type: 'turn_started', ref: REF }], {
			start: run([{ type: 'turn_ended', ref: REF, costUsd: 0, text: '' }], {
				start: runningSession(),
			}).state,
		}).state;
		const { effects } = answer(holdOn(selfStarted).state, true);

		expect(effects).toEqual([{ type: 'worker_interrupt', ref: REF }]);
	});
});
