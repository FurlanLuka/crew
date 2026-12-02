import { describe, expect, it } from 'bun:test';
import type { DevServer, Input, PendingAsk, SessionStatus, State } from '../shared/protocol.js';
import { buildSessionNote, buildSituationNote, decideDelivery, type Delivery } from './delivery.js';
import {
	idleSession,
	permissionAsk,
	REF,
	run,
	runningSession,
	worktree,
} from '../../test/support/reduce.js';

describe('decideDelivery', () => {
	it.each<[SessionStatus, string, Delivery]>([
		['running', 'which file did you change?', 'send'],
		['running', 'btw, run the linter too', 'aside'],
		['running', 'By the way, which file?', 'aside'],
		['running', 'BY THE WAY what changed', 'aside'],
		['running', 'by the way, queue it', 'aside'],
		['running', 'check btwn the two files', 'send'],
		['running', 'look at the subtweet handler', 'send'],
		['running', 'ask it right now: why is the build red', 'send'],
		['blocked', 'by the way, why step 3?', 'aside'],
		['blocked', 'use the new table instead', 'send'],
		['idle', 'by the way, which file?', 'send'],
		['starting', 'btw which file?', 'send'],
		['stopped', 'btw which file?', 'send'],
	])('%s, %p → %s', (status, utterance, delivery) =>
		expect(decideDelivery({ status, utterance })).toBe(delivery),
	);
});

describe('the session note', () => {
	const server = (name: string, state: DevServer['state'], detail: string | null = null) => ({
		name,
		port: 3000,
		url: null,
		state,
		detail,
	});
	const withServers = (start: State, servers: DevServer[]): State => ({
		...start,
		devServers: { [REF]: servers },
	});
	const down = [
		server('api', 'died', 'exit 1: missing DATABASE_URL'),
		server('web', 'running'),
		server('worker', 'not listening'),
		server('jobs', 'starting'),
	];

	it('servers down → the note names each with its detail; nothing down → no note', () => {
		expect(buildSituationNote(down)).toBe(
			'(Voice OS, not the developer — context for the message below: dev servers down: api died (exit 1: missing DATABASE_URL); worker not listening.)',
		);
		expect(buildSituationNote([server('web', 'running'), server('jobs', 'starting')])).toBe('');
	});

	it('only on the first message since it started: a stopped session, or a fresh one with nothing queued', () => {
		const stopped = withServers(
			run([{ type: 'worktrees', worktrees: [worktree(REF)] }]).state,
			down,
		);
		const fresh = withServers(idleSession(), down);
		const busy = withServers(runningSession(), down);

		expect(buildSessionNote(stopped, stopped.sessions[REF]!)).toContain('dev servers down');
		expect(buildSessionNote(fresh, fresh.sessions[REF]!)).toContain('dev servers down');
		expect(buildSessionNote(busy, busy.sessions[REF]!)).toBeUndefined();
		expect(buildSessionNote(idleSession(), idleSession().sessions[REF]!)).toBeUndefined();
	});

	it('the first words sent carry it to the worker, never shown as theirs', () => {
		const { state, effects } = run([{ type: 'send', ref: REF, text: 'check the logs' }], {
			start: withServers(idleSession(), down),
		});

		expect(effects).toContainEqual(
			expect.objectContaining({
				type: 'worker_send',
				text: 'check the logs',
				note: expect.stringContaining('api died'),
			}),
		);
		expect(state.sessions[REF]?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: 'check the logs',
		});
	});

	it('a stopped session: the note rides on the worker_send its start makes; the next send has none', () => {
		const stopped = withServers(
			run([
				{ type: 'worktrees', worktrees: [worktree(REF)] },
				{ type: 'activate', ref: REF },
			]).state,
			down,
		);
		const started = run(
			[
				{ type: 'send', ref: REF, text: 'check the logs' },
				{ type: 'session_started', ref: REF },
			],
			{ start: stopped },
		);
		const first = started.effects.find((effect) => effect.type === 'worker_send');

		expect(first).toMatchObject({
			text: 'check the logs',
			note: expect.stringContaining('api died'),
		});
		expect(started.state.sessions[REF]?.stream.at(-1)).toMatchObject({
			kind: 'user',
			text: 'check the logs',
		});

		const next = run(
			[
				{ type: 'turn_ended', ref: REF, costUsd: 0, text: 'Looked.' },
				{ type: 'send', ref: REF, text: 'and the tests' },
			],
			{ start: started.state },
		);
		const second = next.effects.find((effect) => effect.type === 'worker_send');

		expect(second).toMatchObject({ text: 'and the tests' });
		expect(second).not.toHaveProperty('note');
	});
});

describe('words for a session waiting on an answer', () => {
	it('blocked, but its ask closed meanwhile → queued behind its work', () => {
		const blocked = run([{ type: 'ask_opened', ask: permissionAsk('a1') }], {
			start: runningSession(),
		}).state;
		const { state } = run([{ type: 'send', ref: REF, text: 'check the logs' }], {
			start: { ...blocked, asks: [] },
		});

		expect(state.sessions[REF]?.queue.map((message) => message.text)).toEqual(['check the logs']);
	});

	it('several questions open → answered one at a time', () => {
		const ask: PendingAsk = {
			id: 'q1',
			ref: REF,
			at: 1,
			kind: 'question',
			input: {},
			questions: [
				{ question: 'Which table?', options: [], multiSelect: false },
				{ question: 'Which index?', options: [], multiSelect: false },
			],
		};
		const blocked = run([{ type: 'ask_opened', ask }], { start: runningSession() }).state;
		const first = run([{ type: 'send', ref: REF, text: 'orders' }], { start: blocked });
		const last = run([{ type: 'send', ref: REF, text: 'a partial one' }], { start: first.state });

		expect(first.state.asks).toHaveLength(1);
		expect(last.state.asks).toEqual([]);
		expect(last.effects).toContainEqual(
			expect.objectContaining({
				type: 'resolve_ask',
				result: {
					behavior: 'allow',
					updatedInput: { answers: { 'Which table?': 'orders', 'Which index?': 'a partial one' } },
				},
			}),
		);
	});
});

describe('promote_queued', () => {
	const queuedBehind = () =>
		run(
			[
				{ type: 'send', ref: REF, text: 'use proxy pair' },
				{ type: 'send', ref: REF, text: 'then the tests' },
			],
			{ start: runningSession() },
		).state;

	it('while it works → the words cut the work and go first; the rest keeps its place', () => {
		const start = queuedBehind();
		const target = start.sessions[REF]?.queue[0];
		const { state, effects } = run(
			[{ type: 'promote_queued', ref: REF, queuedId: target?.id ?? '' }],
			{ start },
		);

		expect(effects).toEqual([{ type: 'worker_interrupt', ref: REF }]);
		expect(state.sessions[REF]?.queue).toEqual([
			expect.objectContaining({ id: target?.id, text: 'use proxy pair' }),
			expect.objectContaining({ text: 'then the tests' }),
		]);
	});

	it('while its agents run → nothing is interrupted: the words go into the turn, the agents keep running', () => {
		const start = run(
			[
				{
					type: 'subagent_started',
					ref: REF,
					taskId: 't1',
					agentType: 'reviewer',
					description: 'review the diff',
					isBackground: false,
				},
			],
			{ start: queuedBehind() },
		).state;
		const target = start.sessions[REF]?.queue[0];
		const { state, effects } = run(
			[{ type: 'promote_queued', ref: REF, queuedId: target?.id ?? '' }],
			{ start },
		);

		expect(effects.some((effect) => effect.type === 'worker_interrupt')).toBe(false);
		expect(effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', ref: REF, text: 'use proxy pair' }),
		);
		expect(state.sessions[REF]?.subagents.map((agent) => agent.taskId)).toEqual(['t1']);
		expect(state.sessions[REF]?.queue.map((message) => message.text)).toEqual(['then the tests']);
		expect(state.sessions[REF]?.status).toBe('running');
	});

	it('stopped → moved to the front and the session started; an unknown id changes nothing', () => {
		const stopped = run([{ type: 'worker_exited', ref: REF, error: 'exit 1' }], {
			start: queuedBehind(),
		}).state;
		const last = stopped.sessions[REF]?.queue.at(-1);
		const { state: moved, effects } = run(
			[{ type: 'promote_queued', ref: REF, queuedId: last?.id ?? '' }],
			{ start: stopped },
		);
		const unknown = run([{ type: 'promote_queued', ref: REF, queuedId: 'nope' }], {
			start: stopped,
		});

		expect(moved.sessions[REF]?.queue.map((message) => message.text)).toEqual([
			'then the tests',
			'use proxy pair',
		]);
		expect(effects).toEqual([{ type: 'worker_start', ref: REF, mode: 'auto' }]);
		expect(unknown.state.sessions[REF]).toEqual(stopped.sessions[REF]);
		expect(unknown.effects).toEqual([]);
	});
});

describe('promote_all_queued', () => {
	const send = (text: string, note?: string): Input => ({
		type: 'send',
		ref: REF,
		text,
		...(note ? { note } : {}),
	});
	const twoQueued = () =>
		run([send('use proxy pair', 'note one'), send('then the tests', 'note two')], {
			start: runningSession(),
		}).state;
	const promoteAll: Input = { type: 'promote_all_queued', ref: REF };

	it('while it works → both, in order, cut the work as one message with both notes', () => {
		const start = twoQueued();
		const firstId = start.sessions[REF]?.queue[0]?.id;
		const { state, effects } = run([promoteAll], { start });

		expect(effects).toEqual([{ type: 'worker_interrupt', ref: REF }]);
		expect(state.sessions[REF]?.queue).toEqual([
			{
				id: firstId ?? '',
				text: 'use proxy pair\n\nthen the tests',
				at: expect.any(Number),
				note: 'note one\n\nnote two',
			},
		]);
	});

	it('idle with words waiting → merged at the front, in order', () => {
		const start = idleSession();
		const session = start.sessions[REF]!;
		const waiting: State = {
			...start,
			sessions: {
				...start.sessions,
				[REF]: {
					...session,
					queue: [
						{ id: 'q1', text: 'use proxy pair', at: 1 },
						{ id: 'q2', text: 'then the tests', at: 2 },
					],
				},
			},
		};
		const { state, effects } = run([promoteAll], { start: waiting });

		expect(effects).toEqual([]);
		expect(state.sessions[REF]?.queue).toEqual([
			{ id: 'q1', text: 'use proxy pair\n\nthen the tests', at: 1 },
		]);
	});

	it("stopped, with Voice OS's own retry between them → theirs merged first and started; the retry stays queued", () => {
		const stopped = run([{ type: 'worker_exited', ref: REF, error: 'exit 1' }], {
			start: twoQueued(),
		}).state;
		const [first, second] = stopped.sessions[REF]?.queue ?? [];
		const retry = { id: 'r1', text: 'The user allows this once: retry "x" now.', at: 3 };
		const withRetry: State = {
			...stopped,
			sessions: {
				...stopped.sessions,
				[REF]: {
					...stopped.sessions[REF]!,
					queue: [first!, { ...retry, isRetry: true }, second!],
				},
			},
		};
		const { state, effects } = run([promoteAll], { start: withRetry });

		expect(effects).toEqual([{ type: 'worker_start', ref: REF, mode: 'auto' }]);
		expect(state.sessions[REF]?.queue.map((message) => message.text)).toEqual([
			'use proxy pair\n\nthen the tests',
			retry.text,
		]);
	});

	it('nothing of theirs waiting → nothing changes', () => {
		const start = runningSession();
		const { state, effects } = run([promoteAll], { start });

		expect(effects).toEqual([]);
		expect(state.sessions[REF]).toEqual(start.sessions[REF]);
	});
});

describe('words for a session that is not active', () => {
	// Known to crew, never activated: Voice OS runs no Claude for it.
	const inactive = (): State => run([{ type: 'worktrees', worktrees: [worktree(REF)] }]).state;

	it('sent → they wait in its queue; it is not started', () => {
		const { state, effects } = run([{ type: 'send', ref: REF, text: 'run the tests' }], {
			start: inactive(),
		});

		expect(effects).not.toContainEqual({ type: 'worker_start', ref: REF, mode: 'auto' });
		expect(state.sessions[REF]?.status).toBe('stopped');
		expect(state.sessions[REF]?.queue.map((message) => message.text)).toEqual(['run the tests']);
	});

	it('one promoted to go now → moved to the front, not started', () => {
		const queued = run(
			[
				{ type: 'send', ref: REF, text: 'first' },
				{ type: 'send', ref: REF, text: 'second' },
			],
			{ start: inactive() },
		).state;
		const last = queued.sessions[REF]?.queue.at(-1);
		const { state, effects } = run(
			[{ type: 'promote_queued', ref: REF, queuedId: last?.id ?? '' }],
			{ start: queued },
		);

		expect(effects).toEqual([]);
		expect(state.sessions[REF]?.status).toBe('stopped');
		expect(state.sessions[REF]?.queue.map((message) => message.text)).toEqual(['second', 'first']);
	});

	it('activated → started, and its start sends what waited', () => {
		const queued = run([{ type: 'send', ref: REF, text: 'run the tests' }], {
			start: inactive(),
		}).state;
		const activated = run([{ type: 'activate', ref: REF }], { start: queued });
		const { effects } = run([{ type: 'session_started', ref: REF }], { start: activated.state });

		expect(activated.effects).toContainEqual({ type: 'worker_start', ref: REF, mode: 'auto' });
		expect(effects).toContainEqual(
			expect.objectContaining({ type: 'worker_send', ref: REF, text: 'run the tests' }),
		);
	});
});
