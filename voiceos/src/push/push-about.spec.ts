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

const spoken = (line: string): StreamItemContent => ({
	kind: 'text',
	text: `${line}\n\nI'll run curl -H secret now.`,
	spoken: line,
});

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

	it('two questions, one answered → the other', () => {
		const state = createFixtureState({ ask: 'question' });
		const asks = state.asks.map(
			(ask): PendingAsk =>
				ask.kind === 'question'
					? {
							...ask,
							questions: ['First?', 'Second?'].map((question) => ({
								question,
								options: [],
								multiSelect: false,
							})),
							answers: { 'First?': 'Yes' },
						}
					: ask,
		);

		expect(about({ ...state, asks }, 'question', 'ask:ask-1').lead).toBe('Second?');
	});

	it('a secret → never which one, nor what was said', () => {
		const secret: PendingAsk = {
			id: 's1',
			ref: 'checkout-api/main',
			at: 1,
			kind: 'secret',
			to: REF,
			fromLabel: 'checkout-api/main',
			toLabel: REF,
			what: 'STRIPE_KEY',
			requestId: 'r1',
		};
		const state = { ...saying('The key is in the env file.'), asks: [secret] };

		expect(about(state, 'secret', 'ask:s1')).toEqual({
			lead: 'Another session wants a secret from it. Allow or refuse.',
			context: null,
		});
	});

	it.each([
		['Open https://mac.example.com/phone/secret.', 'Open ….'],
		['Should I open <https://x.example.com/?token=secret>?', 'Should I open …?'],
		['See [the docs](https://x.example.com/a_(b)?k=secret "Docs") now.', 'See the docs now.'],
		['Use <code>curl -H secret</code> now.', 'Use … now.'],
		['Open mac.example.com/phone/secret on it.', 'Open … on it.'],
		['Should I open localhost:3000/a?k=secret?', 'Should I open …?'],
		['Open 100.64.0.1/phone/secret or localhost/phone/secret now.', 'Open … or … now.'],
		['See www.example.com/?k=secret.', 'See ….'],
		[
			'Changed src/push/push-about.ts in store-front/main.',
			'Changed src/push/push-about.ts in store-front/main.',
		],
		['Run <kbd>curl -H secret</kbd> now.', 'Run … now.'],
		['curl -H secret</code>?', 'Open it to read the reply.'],
		['    curl -H secret\n\nThat was it.', 'Open it to read the reply.'],
	])('"%s" → "%s"', (reply, lead) =>
		expect(aboutOf(createFixtureState(), { id: 'f', ref: REF, kind: 'finished', reply }).lead).toBe(
			lead,
		),
	);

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
		expect(lead('It is ready. Should I push it? npm test still runs.')).toBe(
			'Should I push it? npm test still runs.',
		);
		expect(lead('Why did it fail? The cookie expired. Tell me which branch to use.')).toBe(
			'Why did it fail? The cookie expired. Tell me which branch to use.',
		);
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
			expect(finished(`Use this:\n${block}\nThen push.`)).toBe('Use this:');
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
		const TASK = `${REF}#1`;
		const withTask = (patch: { title?: string; summary?: string; said?: string } = {}): State => {
			const { said, ...own } = patch;
			const state = said ? saying(said) : createFixtureState();
			const session = state.sessions[REF];

			return {
				...state,
				sessions: { ...state.sessions, ...(session && { [TASK]: { ...session, ref: TASK } }) },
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
							...own,
						},
					],
				},
			};
		};
		const aboutTask = (state: State, kind: AlertKind = 'task') =>
			aboutOf(state, { id: `${kind}:1`, ref: TASK, kind });

		it('its summary, then its name and what it said', () =>
			expect(aboutTask(withTask({ summary: 'Pick a cache size.', said: 'It works.' }))).toEqual({
				lead: 'Pick a cache size.',
				context: 'Tidy up: It works.',
			}));

		it('no summary → that it waits, and its name', () =>
			expect(aboutTask(withTask())).toEqual({
				lead: "The task can't go on without you.",
				context: 'Tidy up',
			}));

		it('a reply that only asks → which task it is', () => {
			const state = withTask();
			const session = state.sessions[TASK];

			if (session) {
				session.needsUser = { text: 'Should I push it?', at: 1 };
			}

			expect(aboutTask(state, 'reply')).toEqual({ lead: 'Should I push it?', context: 'Tidy up' });
		});

		it.each(['permission', 'plan', 'task', 'finished', 'stopped', 'blocked'] as const)(
			'code in its name, %s → left out; marks that do not pair → no name',
			(kind) => {
				expect(aboutTask(withTask({ title: 'Run `curl -H secret` there' }), kind).context).toBe(
					'Run … there',
				);
				expect(aboutTask(withTask({ title: 'Run `curl -H secret' }), kind).context).toBeNull();
			},
		);
	});

	it('finished with no words → says to open it', () =>
		expect(about(createFixtureState(), 'finished').lead).toBe('Open it to read the reply.'));
});
