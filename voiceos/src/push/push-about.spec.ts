import { describe, expect, it } from 'bun:test';
import { createFixtureState, type FixtureContext } from '../../test/support/state.js';
import type { PendingAsk, State, StreamItem } from '../shared/protocol.js';
import { aboutOf } from './push-about.js';
import type { AlertKind } from './push-track.js';

const REF = 'store-front/main';

type Unplaced<I> = I extends unknown ? Omit<I, 'id' | 'at'> : never;
type StreamItemContent = Unplaced<StreamItem>;

const about = (state: State, kind: AlertKind, id = `${kind}:1`) =>
	aboutOf(state, { id, ref: REF, kind });

const streaming = (state: State, items: StreamItemContent[]): State => {
	const session = state.sessions[REF];

	return session
		? {
				...state,
				sessions: {
					...state.sessions,
					[REF]: {
						...session,
						stream: items.map((item, at): StreamItem => ({ ...item, id: `i${at}`, at })),
					},
				},
			}
		: state;
};

const spoken = (line: string): StreamItemContent => ({ kind: 'text', text: line, spoken: line });

const saying = (line: string, context: FixtureContext = {}): State =>
	streaming(createFixtureState(context), [{ kind: 'user', text: 'Tidy up' }, spoken(line)]);

describe('aboutOf', () => {
	it('a reply that asks → its question, then the rest of its line', () => {
		const state = createFixtureState({
			needs: REF,
			asked: 'The login test is fixed. The cookie expired. Should I push it?',
		});

		expect(about(state, 'reply')).toEqual({
			lead: 'Should I push it?',
			context: 'The login test is fixed. The cookie expired.',
		});
	});

	it('a reply that waits without a question mark → its line', () => {
		const state = createFixtureState({ needs: REF, asked: 'Tell me which branch.' });

		expect(about(state, 'reply')).toEqual({ lead: 'Tell me which branch.', context: null });
	});

	it('a question → the one still open, and what it said before it', () => {
		const state = saying('Two ways to store events.', { ask: 'question' });

		expect(about(state, 'question', 'ask:ask-1')).toEqual({
			lead: 'Where should events go?',
			context: 'Two ways to store events.',
		});
	});

	it('a permission → its kind and what it was at, never the command', () => {
		const state = saying('The tests pass.', { ask: 'permission', askOn: REF });
		const words = about(state, 'permission', 'ask:ask-1');

		expect(words).toEqual({ lead: 'It wants to run a command.', context: 'The tests pass.' });
		expect(JSON.stringify(words)).not.toContain('git push');
	});

	it('a plan → its title, never its steps', () => {
		const state = createFixtureState({ ask: 'plan' });
		const withPlan = (plan: string): State => ({
			...state,
			asks: state.asks.map((ask): PendingAsk => (ask.kind === 'plan' ? { ...ask, plan } : ask)),
		});

		expect(
			about(withPlan('# Store the events\n\nDrop the orders table.'), 'plan', 'ask:ask-1'),
		).toEqual({ lead: 'Its plan is ready for you to approve.', context: 'Store the events' });

		for (const plan of ['Drop the orders table.', 'Run this:\n\n# drop the table', '#\nDrop it.']) {
			const state = streaming(withPlan(plan), [spoken('I drop the orders table.')]);

			expect(about(state, 'plan', 'ask:ask-1').context).toBeNull();
		}
	});

	it('a blocked call → never the call', () => {
		const state = saying('Cleaning the build.', { denied: REF });

		expect(about(state, 'blocked')).toEqual({
			lead: 'A call it tried was blocked.',
			context: 'Cleaning the build.',
		});
	});

	it('a secret → never which one, nor what was said', () =>
		expect(about(saying('The key is in the env file.'), 'secret').context).toBeNull());

	it('finished → the reply, its line to be heard first, whatever the stream last held', () => {
		const state = saying('Checking the logs, back shortly.');
		const finished = (reply: string) =>
			aboutOf(state, { id: 'finished:1', ref: REF, kind: 'finished', reply }).lead;

		expect(finished('<spoken>The search is faster.</spoken>\n\nAll of it.')).toBe(
			'The search is faster.',
		);
		expect(finished('<spoken></spoken>\n\nAll of it.')).toBe('All of it.');
		expect(finished('The long reply, with **bold** and [a link](https://example.com).')).toBe(
			'The long reply, with bold and a link.',
		);
	});

	it('two questions in a row → both; an abbreviation ends none', () => {
		const lead = (asked: string) => about(createFixtureState({ needs: REF, asked }), 'reply').lead;

		expect(lead('It is ready. Should I push it? Or wait for the review?')).toBe(
			'Should I push it? Or wait for the review?',
		);
		expect(lead('Done. Should I use a cache, e.g. Redis?')).toBe(
			'Should I use a cache, e.g. Redis?',
		);
		expect(lead('Should I push it? npm test still runs.')).toBe('Should I push it?');
		expect(lead('The work is done. npm test passes, should I push it?')).toBe(
			'npm test passes, should I push it?',
		);

		for (const whole of [
			'Should I run it at 9 a.m. or at noon?',
			'Should I delete the caches (logs, etc.) and push?',
			'Should I drop the "Saved!" toast now?',
		]) {
			expect(lead(whole)).toBe(whole);
		}

		expect(lead('Done. Should I run `curl -H secret` now?')).toBe('Should I run … now?');
	});

	it('its notes between calls → never shown, nor code in its line', () => {
		const state = streaming(createFixtureState({ ask: 'permission', askOn: REF }), [
			{ kind: 'user', text: 'Deploy' },
			spoken('Trying ``curl -H `secret` `` and `curl -H secret` on staging, see `deploy.md`.'),
			{ kind: 'text', text: "I'll run curl -H secret now." },
		]);

		expect(about(state, 'permission', 'ask:ask-1').context).toBe(
			'Trying … and … on staging, see ….',
		);
	});

	it('a block of code → the words before it; marks that do not pair → no words of its own', () => {
		const finished = (reply: string) =>
			aboutOf(createFixtureState(), { id: 'finished:1', ref: REF, kind: 'finished', reply }).lead;

		for (const block of [
			'```sh\nx\n```',
			'~~~sh\nx\n~~~',
			'````md\n```sh\nx\n```\n````',
			'- ~~~sh\n  x\n  ~~~',
			'    x',
		]) {
			expect(finished(`Use this:\n${block}\nThen push.`)).toMatch(/^Use this:( -)?$/);
		}

		expect(finished('The ` key was lost. I ran `curl -H secret`.')).toBe(
			'Open it to read the reply.',
		);
		expect(
			about(createFixtureState({ needs: REF, asked: '&& git push -f origin main`?' }), 'reply')
				.lead,
		).toBe('It stopped to ask you something.');
	});

	it('said of the work before → not said of this one; an approval is the same work', () => {
		const state = createFixtureState({ ask: 'permission', askOn: REF });
		const after = (item: StreamItemContent) =>
			about(streaming(state, [spoken('The login test is fixed.'), item]), 'permission').context;

		expect(after({ kind: 'user', text: 'Deploy to staging' })).toBeNull();

		expect(after({ kind: 'user', text: 'Merge it', from: `${REF}#3` })).toBeNull();
		expect(after({ kind: 'user', text: 'Go on', isApproval: true })).toBe(
			'The login test is fixed.',
		);
	});

	describe('a task', () => {
		const withTask = (summary?: string): State => ({
			...createFixtureState(),
			tasks: {
				[REF]: [
					{
						n: 1,
						id: 'abc123',
						title: 'Tidy up',
						status: 'needs_you',
						budget: { spent: 0 },
						rounds: { count: 1 },
						created: '2026-12-01T10:00:00Z',
						updated: '2026-12-01T10:00:00Z',
						...(summary && { summary }),
					},
				],
			},
		});
		const aboutTask = (state: State) =>
			aboutOf(state, { id: `task:${REF}#1`, ref: `${REF}#1`, kind: 'task' });

		it('with a summary → that, then its name', () =>
			expect(aboutTask(withTask('Pick a cache size.'))).toEqual({
				lead: 'Pick a cache size.',
				context: 'Tidy up',
			}));

		it('without → that it waits, and its name', () =>
			expect(aboutTask(withTask())).toEqual({
				lead: "The task can't go on without you.",
				context: 'Tidy up',
			}));
	});

	it('nothing said yet → what kind of answer it waits for', () =>
		expect(about(createFixtureState(), 'finished').lead).toBe('Open it to read the reply.'));
});
