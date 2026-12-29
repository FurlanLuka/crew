import { describe, expect, it } from 'bun:test';
import { createFixtureState, type FixtureContext } from '../../test/support/state.js';
import type { PendingAsk, State } from '../shared/protocol.js';
import { aboutOf } from './push-about.js';
import type { AlertKind } from './push-track.js';

const REF = 'store-front/main';

const about = (state: State, kind: AlertKind, id = `${kind}:1`) =>
	aboutOf(state, { id, ref: REF, kind });

const saying = (said: string, context: FixtureContext = {}): State =>
	createFixtureState({
		...context,
		work: [{ ref: REF, request: 'Tidy up', minutesAgo: 2, idle: true, said }],
	});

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
		expect(about(withPlan('Drop the orders table.'), 'plan', 'ask:ask-1').context).toBeNull();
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

	it('finished → what it said, its line to be heard first', () => {
		const state = saying('The long reply, with **bold** and [a link](https://example.com).');
		const session = state.sessions[REF];

		expect(about(state, 'finished').lead).toBe('The long reply, with bold and a link.');

		const spoken: State = {
			...state,
			sessions: {
				...state.sessions,
				...(session && {
					[REF]: {
						...session,
						stream: [
							{ id: 's', at: 1, kind: 'text', text: 'All of it.', spoken: 'The search is faster.' },
						],
					},
				}),
			},
		};

		expect(about(spoken, 'finished').lead).toBe('The search is faster.');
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
