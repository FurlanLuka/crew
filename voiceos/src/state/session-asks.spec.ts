import { describe, expect, it } from 'bun:test';
import { run, worktree } from '../../test/support/reduce.js';
import type { Input, State } from '../shared/protocol.js';
import type { Effect } from './reducer.js';
import { SUBAGENT_ITEMS_KEPT } from './subagents.js';
import { PEER_REQUESTS_PER_TURN, resolveAskTarget } from './session-asks.js';

const STORE = 'store-front/main';
const CHECKOUT = 'checkout-api/main';
const REMOTE_CHECKOUT = 'vm1:checkout-api/main';
const REMOTE_STORE = 'vm1:store-front/wrk2';

// Four active sessions on two machines, all idle.
const sessions = (): State =>
	run([
		{ type: 'machines', machines: [{ id: 'vm1', host: 'dev@vm1', name: 'Build box' }] },
		{
			type: 'worktrees',
			worktrees: [
				worktree(STORE),
				worktree(CHECKOUT),
				worktree(REMOTE_CHECKOUT),
				worktree(REMOTE_STORE),
			],
		},
		...[STORE, CHECKOUT, REMOTE_CHECKOUT, REMOTE_STORE].flatMap((ref): Input[] => [
			{ type: 'activate', ref },
			{ type: 'session_started', ref },
		]),
	]).state;

const busy = (state: State, ref: string): State =>
	run([{ type: 'send', ref, text: 'keep working' }], { start: state }).state;

const request = (
	kind: 'ask' | 'task' | 'secret',
	text: string,
	{
		ref = STORE,
		session = 'checkout',
		id = 'r1',
	}: { ref?: string; session?: string; id?: string } = {},
): Extract<Input, { type: 'session_ask_requested' }> => ({
	type: 'session_ask_requested',
	ref,
	id,
	kind,
	session,
	text,
	files: [],
});

const answered = (effects: Effect[]) =>
	effects.flatMap((effect) => (effect.type === 'session_ask_answered' ? [effect.text] : []));
const cardsOf = (state: State, ref: string) =>
	(state.sessions[ref]?.stream ?? []).filter((item) => item.kind === 'session_ask');

describe('resolveAskTarget', () => {
	it("a name on the asker's own machine and on another → the asker's", () => {
		const state = sessions();

		expect(resolveAskTarget(state, STORE, 'checkout api main')).toEqual({
			kind: 'one',
			ref: CHECKOUT,
		});
		expect(resolveAskTarget(state, REMOTE_STORE, 'checkout api main')).toEqual({
			kind: 'one',
			ref: REMOTE_CHECKOUT,
		});
	});

	it('the full ref → that session, whatever machine', () =>
		expect(resolveAskTarget(sessions(), STORE, REMOTE_CHECKOUT)).toEqual({
			kind: 'one',
			ref: REMOTE_CHECKOUT,
		}));

	it('unknown → refused with the sessions it could mean', () => {
		const refused = resolveAskTarget(sessions(), STORE, 'billing');

		expect(refused.kind).toBe('refused');
		expect(refused.kind === 'refused' && refused.reason).toContain(
			'No active session is called "billing"',
		);
		expect(refused.kind === 'refused' && refused.reason).toContain(`(${REMOTE_CHECKOUT})`);
	});

	it('itself → refused', () =>
		expect(resolveAskTarget(sessions(), STORE, STORE)).toEqual({
			kind: 'refused',
			reason: 'That is you: ask another session.',
		}));
});

describe('an ask', () => {
	it('→ a card on the asker, a side-panel run on the asked session (no card there), and a copy of it is run', () => {
		const { state, effects } = run(
			[request('ask', 'Which retry limit?', { session: 'checkout api main' })],
			{
				start: sessions(),
			},
		);

		expect(effects).toContainEqual({
			type: 'session_fork',
			ref: CHECKOUT,
			id: 'r1',
			fromLabel: STORE,
			question: 'Which retry limit?',
		});
		expect(cardsOf(state, STORE)).toMatchObject([
			{ peer: CHECKOUT, peerRef: CHECKOUT, status: 'asking' },
		]);
		expect(cardsOf(state, CHECKOUT)).toEqual([]);
		expect(state.sessions[CHECKOUT]?.peerRuns).toMatchObject([
			{
				requestId: 'r1',
				kind: 'ask',
				fromRef: STORE,
				fromLabel: STORE,
				text: 'Which retry limit?',
				status: 'asking',
				settledAt: null,
				items: [],
			},
		]);
		expect(state.sessions[STORE]?.peerRequestsInTurn).toBe(1);
	});

	it('answered → the card and the run settle and the asker hears the answer once; a late repeat is ignored', () => {
		const asked = run([request('ask', 'Which retry limit?', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const settled: Input = {
			type: 'session_fork_settled',
			ref: CHECKOUT,
			id: 'r1',
			status: 'answered',
			answer: 'Five tries.',
			files: [],
			read: ['src/retry.ts'],
		};
		const { state, effects } = run([settled], { start: asked });

		expect(answered(effects)).toEqual([`${CHECKOUT} answered:\n\nFive tries.`]);
		expect(cardsOf(state, STORE)).toMatchObject([
			{ status: 'answered', answer: 'Five tries.', read: ['src/retry.ts'], settledAt: 1000 },
		]);
		expect(state.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({
			status: 'answered',
			answer: 'Five tries.',
			step: null,
			settledAt: 1000,
		});
		expect(answered(run([settled], { start: state }).effects)).toEqual([]);
	});

	it('no answer in time → failed, and the asker is told', () => {
		const asked = run([request('ask', 'q', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const { state, effects } = run([{ type: 'peer_expired', key: 'r1' }], { start: asked });

		expect(answered(effects)).toEqual([`No answer from ${CHECKOUT} in time.`]);
		expect(cardsOf(state, STORE)).toMatchObject([{ status: 'failed' }]);
	});

	it(`more than ${PEER_REQUESTS_PER_TURN} in one turn → the next is refused, no copy runs`, () => {
		const start = run(
			[1, 2, 3].map((n) => request('ask', 'q', { session: 'checkout api main', id: `r${n}` })),
			{ start: sessions() },
		).state;
		const { effects } = run([request('ask', 'q', { session: 'checkout api main', id: 'r4' })], {
			start,
		});

		expect(effects.some((effect) => effect.type === 'session_fork')).toBe(false);
		expect(answered(effects)[0]).toContain('You already made 3 requests');
	});
});

describe('a secret', () => {
	const requested = () =>
		run([request('secret', 'STRIPE_KEY', { session: 'checkout api main' })], { start: sessions() });

	it('→ never read until the developer allows it; the asker is told to wait for a message', () => {
		const { state, effects } = requested();

		expect(state.asks).toMatchObject([
			{ kind: 'secret', what: 'STRIPE_KEY', to: CHECKOUT, ref: STORE },
		]);
		expect(effects.some((effect) => effect.type === 'secret_transfer')).toBe(false);
		expect(answered(effects)[0]).toContain('Asked the developer to allow copying STRIPE_KEY');
	});

	it('allowed → copied by the machine that has it; the path, never the value, reaches the asker', () => {
		const allowed = run([{ type: 'answer_peer', askId: 'r1:ok', isApproved: true }], {
			start: requested().state,
		});

		expect(allowed.effects).toContainEqual({
			type: 'secret_transfer',
			ref: CHECKOUT,
			id: 'r1',
			what: 'STRIPE_KEY',
			toRef: STORE,
		});

		const copied = run(
			[
				{
					type: 'secret_transferred',
					ref: STORE,
					id: 'r1',
					path: '/s/store-front_main/r1/STRIPE_KEY.env',
				},
			],
			{ start: allowed.state },
		).state;

		// Told by the server, never as words of the asked session.
		expect(copied.sessions[STORE]?.stream.at(-1)).toMatchObject({
			kind: 'user',
			from: 'crew',
		});
		expect(JSON.stringify(copied.sessions[STORE]?.stream.at(-1))).toContain(
			'/s/store-front_main/r1/STRIPE_KEY.env',
		);
		expect(cardsOf(copied, STORE)[0]).toMatchObject({
			status: 'answered',
			answer: '/s/store-front_main/r1/STRIPE_KEY.env',
		});
		expect(copied.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({
			kind: 'secret',
			text: 'STRIPE_KEY',
			status: 'answered',
			answer: null,
		});
	});
});

describe('what keeps it tidy', () => {
	it('the asker interrupted, or its worker gone → the Allow still waits; its lapse clears the request', () => {
		const secret = run([request('secret', 'STRIPE_KEY', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const interrupted = run([{ type: 'interrupt', ref: STORE }], { start: secret }).state;
		const exited = run([{ type: 'worker_exited', ref: STORE, error: null }], {
			start: interrupted,
		}).state;

		expect(exited.asks).toMatchObject([{ id: 'r1:ok', kind: 'secret' }]);

		const lapsed = run([{ type: 'peer_expired', key: 'r1:ok' }], { start: exited }).state;

		expect(lapsed.asks).toEqual([]);
		expect(lapsed.peerRequests).toEqual([]);
		expect(cardsOf(lapsed, STORE)[0]).toMatchObject({ status: 'refused' });
	});

	it('an Allow whose ask went first (its machine removed) → its lapse still clears the request', () => {
		const secret = run([request('secret', 'STRIPE_KEY', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const gone = { ...secret, asks: [] };

		expect(
			run([{ type: 'peer_expired', key: 'r1:ok' }], { start: gone }).state.peerRequests,
		).toEqual([]);
	});

	it('a secret allowed but never copied in time → the asker is told, as it was promised a message', () => {
		const secret = run([request('secret', 'STRIPE_KEY', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const allowedSecret = run([{ type: 'answer_peer', askId: 'r1:ok', isApproved: true }], {
			start: secret,
		}).state;
		const expired = run([{ type: 'peer_expired', key: 'r1' }], { start: allowedSecret }).state;

		expect(expired.sessions[STORE]?.stream.at(-1)).toMatchObject({
			kind: 'user',
			from: 'crew',
			text: `The secret from ${CHECKOUT} could not be copied: no answer in time.`,
		});
		expect(cardsOf(expired, STORE)[0]).toMatchObject({
			status: 'failed',
			answer: 'no answer in time',
		});
		expect(expired.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({ status: 'failed' });
	});

	it('a copy that failed → the asker is told why', () => {
		const secret = run(
			[
				request('secret', 'STRIPE_KEY', { session: 'checkout api main' }),
				{ type: 'answer_peer', askId: 'r1:ok', isApproved: true },
				{
					type: 'secret_transferred',
					ref: CHECKOUT,
					id: 'r1',
					path: null,
					reason: "STRIPE_KEY is not in the session's .env files",
				},
			],
			{ start: sessions() },
		).state;

		expect(secret.sessions[STORE]?.stream.at(-1)).toMatchObject({
			text: `The secret from ${CHECKOUT} could not be copied: STRIPE_KEY is not in the session's .env files.`,
		});
		expect(cardsOf(secret, STORE)[0]).toMatchObject({
			status: 'failed',
			answer: "STRIPE_KEY is not in the session's .env files",
		});
		expect(secret.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({
			status: 'failed',
			answer: "STRIPE_KEY is not in the session's .env files",
		});
	});

	it('a refusal counts for nothing; the count starts over with the next turn', () => {
		const refused = run([request('ask', 'q', { session: 'nobody' })], { start: sessions() }).state;

		expect(refused.sessions[STORE]?.peerRequestsInTurn).toBe(0);

		const counted = run([request('ask', 'q', { session: 'checkout api main', id: 'r2' })], {
			start: busy(refused, STORE),
		}).state;
		const ended = run([{ type: 'turn_ended', ref: STORE, costUsd: 0, text: '' }], {
			start: counted,
		}).state;

		expect(counted.sessions[STORE]?.peerRequestsInTurn).toBe(1);
		expect(ended.sessions[STORE]?.peerRequestsInTurn).toBe(0);
	});
});

describe("the copy's steps on the asked session", () => {
	const asking = (): State =>
		run([request('ask', 'Which retry limit?', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
	const item = (summary: string): Input => ({
		type: 'session_fork_item',
		ref: CHECKOUT,
		id: 'r1',
		item: { kind: 'tool', name: 'Grep', summary },
	});

	it('each step joins its run; a call is the live step', () => {
		const state = run(
			[
				{
					type: 'session_fork_item',
					ref: CHECKOUT,
					id: 'r1',
					item: { kind: 'text', text: 'Looking.' },
				},
				item('search for MAX_RETRIES'),
			],
			{ start: asking() },
		).state;

		expect(state.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({
			step: 'search for MAX_RETRIES',
			items: [
				{ kind: 'text', text: 'Looking.' },
				{ kind: 'tool', summary: 'search for MAX_RETRIES' },
			],
		});
	});

	it('a step for an unknown request, or after its run settled (late, or the main restarted) → nothing', () => {
		const start = asking();

		expect(run([{ ...item('x'), id: 'r9' } as Input], { start }).state.sessions[CHECKOUT]).toBe(
			start.sessions[CHECKOUT],
		);

		const expired = run([{ type: 'peer_expired', key: 'r1' }], { start }).state;

		expect(expired.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({
			status: 'failed',
			settledAt: 1000,
		});
		expect(
			run([item('late')], { start: expired }).state.sessions[CHECKOUT]?.peerRuns[0]?.items,
		).toEqual([]);
	});

	it(`past ${SUBAGENT_ITEMS_KEPT} steps → the newest kept; a text after a call keeps the call as the step`, () => {
		const many = Array.from(
			{ length: SUBAGENT_ITEMS_KEPT + 5 },
			(_, n): Input => item(`step ${n}`),
		);
		const state = run(
			[
				...many,
				{ type: 'session_fork_item', ref: CHECKOUT, id: 'r1', item: { kind: 'text', text: 'hm' } },
			],
			{ start: asking() },
		).state;
		const peerRun = state.sessions[CHECKOUT]?.peerRuns[0];

		expect(peerRun?.items).toHaveLength(SUBAGENT_ITEMS_KEPT);
		expect(peerRun?.items[0]).toMatchObject({ summary: 'step 6' });
		expect(peerRun?.step).toBe(`step ${SUBAGENT_ITEMS_KEPT + 4}`);
	});

	it('a remote too old to send steps → the run still settles, with none', () => {
		const state = run(
			[
				{
					type: 'session_fork_settled',
					ref: CHECKOUT,
					id: 'r1',
					status: 'answered',
					answer: 'Five.',
					files: [],
					read: [],
				},
			],
			{ start: asking() },
		).state;

		expect(state.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({ status: 'answered', items: [] });
	});

	it('the asked session restarts or clears its conversation → its runs stay', () => {
		const state = run(
			[
				{ type: 'worker_exited', ref: CHECKOUT, error: null },
				{ type: 'conversation_reset', ref: CHECKOUT },
			],
			{ start: asking() },
		).state;

		expect(state.sessions[CHECKOUT]?.peerRuns).toHaveLength(1);
	});
});

describe('a secret, on both sides', () => {
	const asked = (): State =>
		run([request('secret', 'STRIPE_KEY', { session: 'checkout api main' })], { start: sessions() })
			.state;

	it('asked → the card waits for the OK; the asked session has a secret run, not a card', () => {
		const state = asked();

		expect(cardsOf(state, STORE)[0]).toMatchObject({ status: 'waiting_ok', peerRef: CHECKOUT });
		expect(cardsOf(state, CHECKOUT)).toEqual([]);
		expect(state.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({
			kind: 'secret',
			text: 'STRIPE_KEY',
			status: 'waiting_ok',
		});
	});

	it('the developer says no → refused on both', () => {
		const state = run([{ type: 'answer_peer', askId: 'r1:ok', isApproved: false }], {
			start: asked(),
		}).state;

		expect(cardsOf(state, STORE)[0]).toMatchObject({ status: 'refused' });
		expect(state.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({ status: 'refused' });
	});

	it('allowed → copying on both, with no status words in the answer', () => {
		const state = run([{ type: 'answer_peer', askId: 'r1:ok', isApproved: true }], {
			start: asked(),
		}).state;

		expect(cardsOf(state, STORE)[0]).toMatchObject({ status: 'asking' });
		expect(cardsOf(state, STORE)[0]?.answer).toBeUndefined();
		expect(state.sessions[CHECKOUT]?.peerRuns[0]).toMatchObject({ status: 'asking' });
	});
});

describe('work an ask would need', () => {
	it('→ never an Allow: the asker hears to open a task there', () => {
		const asked = run([request('ask', 'Does /orders work?', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const settled = run(
			[
				{
					type: 'session_fork_settled',
					ref: CHECKOUT,
					id: 'r1',
					status: 'needs_work',
					answer: 'run the staging check',
					files: [],
					read: [],
				},
			],
			{ start: asked },
		);

		expect(settled.state.asks).toEqual([]);
		expect(settled.state.peerRequests).toEqual([]);
		expect(answered(settled.effects)[0]).toContain('open_task');
		expect(cardsOf(settled.state, STORE)[0]).toMatchObject({ status: 'failed' });
	});
});

describe('open_task', () => {
	it('no workstream named → its own: crew task add there, no report owed to its own main session', () => {
		const { state, effects } = run([request('task', 'Fix the cart total', { session: '' })], {
			start: sessions(),
		});

		expect(effects).toContainEqual(
			expect.objectContaining({
				type: 'crew_task',
				ref: STORE,
				command: { type: 'task_add', ref: STORE, title: 'Fix the cart total' },
				next: { kind: 'answer', ref: STORE, id: 'r1' },
			}),
		);
		expect(cardsOf(state, STORE)[0]).toMatchObject({ request: 'task', status: 'asking' });
	});

	it("another machine's workstream → added there, reporting to the asker as that machine names it", () => {
		const { effects } = run(
			[
				{
					...request('task', 'Check the logs', { session: REMOTE_CHECKOUT }),
					body: 'Since the deploy.',
				},
			],
			{ start: sessions() },
		);

		expect(effects).toContainEqual(
			expect.objectContaining({
				type: 'crew_task',
				ref: REMOTE_CHECKOUT,
				command: {
					type: 'task_add',
					ref: CHECKOUT,
					title: 'Check the logs',
					body: 'Since the deploy.',
					from: `main:${STORE}`,
				},
			}),
		);
	});

	it('crew answered → the asker hears the task it opened; refused → why', () => {
		const opened = run([request('task', 'Fix it', { session: 'checkout api main' })], {
			start: sessions(),
		}).state;
		const done = (ok: boolean): Input => ({
			type: 'crew_task_done',
			id: 'r1',
			ref: CHECKOUT,
			ok,
			stdout: ok ? `${CHECKOUT}#4\tnot_started\tFix it\n` : '',
			error: ok ? null : 'no workstream',
			next: { kind: 'answer', ref: STORE, id: 'r1' },
		});
		const yes = run([done(true)], { start: opened });
		const no = run([done(false)], { start: opened });

		expect(answered(yes.effects)[0]).toContain(`Opened task ${CHECKOUT}#4`);
		expect(cardsOf(yes.state, STORE)[0]).toMatchObject({ status: 'answered' });
		expect(answered(no.effects)[0]).toContain('no workstream');
		expect(cardsOf(no.state, STORE)[0]).toMatchObject({ status: 'failed' });
	});
});

describe('ask_main', () => {
	it("a task asks → its workstream's main session, whatever name it wrote", () => {
		const withTask = run(
			[
				{
					type: 'worktrees',
					worktrees: [
						{
							...worktree(STORE),
							tasks: [
								{
									n: 2,
									id: 'a1b2c3',
									title: 'Fix it',
									status: 'working',
									budget: { spent: 0 },
									rounds: { count: 1 },
									created: '2026-10-02T09:30:00Z',
									updated: '2026-10-02T09:30:00Z',
								},
							],
						},
						worktree(CHECKOUT),
						worktree(REMOTE_CHECKOUT),
						worktree(REMOTE_STORE),
					],
				},
			],
			{ start: sessions() },
		).state;
		const { effects } = run(
			[{ ...request('ask', 'Which port?', { ref: `${STORE}#2`, session: '' }), toMain: true }],
			{ start: withTask },
		);

		expect(effects).toContainEqual(expect.objectContaining({ type: 'session_fork', ref: STORE }));
	});

	it('the main session itself → refused', () => {
		const { effects } = run([{ ...request('ask', 'Which port?', { session: '' }), toMain: true }], {
			start: sessions(),
		});

		expect(answered(effects)[0]).toContain('main session');
	});
});

describe('a task opened by the Setup session', () => {
	const withCrew = (): State =>
		run(
			[
				{
					type: 'worktrees',
					worktrees: [
						{ ...worktree('setup'), isPinned: true },
						worktree(STORE),
						worktree(CHECKOUT),
					],
				},
			],
			{ start: sessions() },
		).state;

	it('for a named workstream → added there, with no sender: crew takes no reports for it', () => {
		const { effects } = run(
			[request('task', 'Fix the retries', { ref: 'setup', session: CHECKOUT })],
			{
				start: withCrew(),
			},
		);
		const added = effects.find((effect) => effect.type === 'crew_task');

		expect(added).toMatchObject({
			ref: CHECKOUT,
			command: { type: 'task_add', ref: CHECKOUT, title: 'Fix the retries' },
		});
		expect(added).not.toHaveProperty('command.from');
	});

	it('with no workstream named → refused: it has none of its own', () => {
		const { effects } = run([request('task', 'Fix it', { ref: 'setup', session: '' })], {
			start: withCrew(),
		});

		expect(effects.some((effect) => effect.type === 'crew_task')).toBe(false);
		expect(answered(effects)[0]).toContain('name the workstream');
	});
});
