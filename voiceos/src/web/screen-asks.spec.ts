import { describe, expect, it } from 'bun:test';
import { run, worktree } from '../../test/support/reduce.js';
import { listOpenAsks } from '../shared/active.js';
import type { PendingAsk, State } from '../shared/protocol.js';
import { createInitialState, createSession, type Effect } from '../state/reducer.js';
import {
	describeSessionState,
	readScreenAsk,
	readScreenDenial,
	readSessionAsk,
	toRestartAction,
} from './screen-asks.js';

const createState = (patch: Partial<State> = {}): State => ({
	...createInitialState(),
	sessions: Object.fromEntries(
		['store-front/main', 'checkout-api/main', 'vm1:api/main'].map((ref) => [
			ref,
			createSession({ ref, label: ref, branch: 'b', cwd: '/w', dirs: [], isPinned: false }),
		]),
	),
	...patch,
});

describe('readScreenAsk', () => {
	const plan = (ref: string) =>
		({ id: `a-${ref}`, ref, at: 1, kind: 'plan', input: {}, plan: 'p' }) as const;

	it("the session on screen's open ask, never another session's", () => {
		const state = createState({
			view: { kind: 'session', ref: 'store-front/main' },
			asks: [plan('checkout-api/main'), plan('store-front/main')],
		});

		expect(readScreenAsk(state)?.id).toBe('a-store-front/main');
	});

	it('another session asking, or no session on screen → nothing docked', () => {
		const asks = [plan('checkout-api/main')];

		expect(
			readScreenAsk(createState({ view: { kind: 'session', ref: 'store-front/main' }, asks })),
		).toBeNull();
		expect(readScreenAsk(createState({ view: { kind: 'active' }, asks }))).toBeNull();
	});
});

describe("a setup session's ask: Set up's to answer, never Voice OS's", () => {
	const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };
	const SETUP_REFS = ['setup', 'vm1:setup'];

	const question = (ref: string): PendingAsk => ({
		id: `q-${ref}`,
		ref,
		at: 1,
		kind: 'question',
		input: {},
		questions: [
			{
				question: 'How should the worker reach Redis?',
				multiSelect: false,
				options: [{ label: 'I have Redis on :6379' }, { label: 'Skip the worker' }],
			},
		],
	});

	// This Mac's setup and vm1's, both running, each asking; a worktree session on screen.
	const opened = () =>
		run([
			{ type: 'machines', machines: [VM1] },
			{
				type: 'worktrees',
				worktrees: [
					{ ...worktree('setup'), isPinned: true },
					worktree('store-front/main'),
					{ ...worktree('vm1:setup'), label: 'setup', isPinned: true },
				],
			},
			{ type: 'session_started', ref: 'setup' },
			{
				type: 'machine_resynced',
				id: 'vm1',
				inputs: [{ type: 'session_started', ref: 'vm1:setup' }],
			},
			{ type: 'ask_opened', ask: question('setup') },
			{ type: 'ask_opened', ask: question('vm1:setup') },
		]);

	const resolved = (effects: Effect[]) =>
		effects.flatMap((effect) =>
			effect.type === 'resolve_ask' ? [{ ref: effect.ref, behavior: effect.result.behavior }] : [],
		);

	it('readable for Set up on each machine, never docked in Voice OS', () => {
		const { state } = opened();

		expect(listOpenAsks(state)).toEqual([]);

		for (const ref of SETUP_REFS) {
			expect(readSessionAsk(state, ref)?.id).toBe(`q-${ref}`);
			expect(readScreenAsk({ ...state, view: { kind: 'session', ref } })).toBeNull();
		}

		expect(
			readScreenAsk({ ...state, view: { kind: 'session', ref: 'store-front/main' } }),
		).toBeNull();
	});

	for (const ref of SETUP_REFS) {
		it(`${ref}: an option clicked → resolved there; ✕ → declined`, () => {
			const start = opened().state;
			const answered = run(
				[
					{
						type: 'answer_question',
						askId: `q-${ref}`,
						answers: { 'How should the worker reach Redis?': 'Skip the worker' },
					},
				],
				{ start },
			);

			expect(resolved(answered.effects)).toEqual([{ ref, behavior: 'allow' }]);
			expect(readSessionAsk(answered.state, ref)).toBeNull();

			const declined = run([{ type: 'decline_question', askId: `q-${ref}` }], { start });

			expect(resolved(declined.effects)).toEqual([{ ref, behavior: 'deny' }]);
			expect(readSessionAsk(declined.state, ref)).toBeNull();
		});
	}
});

describe('describeSessionState', () => {
	it('an open ask is not the state row: it is docked above the bar', () =>
		expect(
			describeSessionState(
				createState({
					asks: [{ id: 'a1', ref: 'store-front/main', at: 1, kind: 'plan', input: {}, plan: 'p' }],
				}),
				'store-front/main',
			).kind,
		).toBe('none'));

	it("a remote machine that dropped → 'dropped' with its name", () =>
		expect(
			describeSessionState(
				createState({
					machines: {
						vm1: {
							id: 'vm1',
							host: 'vm1',
							name: 'Build box',
							status: 'unreachable',
							detail: null,
							since: 1,
						},
					},
				}),
				'vm1:api/main',
			),
		).toEqual({ kind: 'dropped', machine: 'Build box', detail: null }));

	it('stopped with an error → crashed', () => {
		const state = createState();
		const session = state.sessions['store-front/main'];

		if (session) {
			state.sessions['store-front/main'] = { ...session, status: 'stopped', error: 'exit 1' };
		}

		expect(describeSessionState(state, 'store-front/main')).toEqual({
			kind: 'crashed',
			error: 'exit 1',
		});
	});

	it('nothing wrong → none', () =>
		expect(describeSessionState(createState(), 'store-front/main').kind).toBe('none'));

	it('a blocked call is not the state row either: it is docked, for the session on screen only', () => {
		const denial = {
			id: 'd1',
			ref: 'store-front/main',
			at: 1,
			toolName: 'Bash',
			summary: 'rm -rf dist',
		};
		// Another session's comes first: the dock must never offer to allow that one here.
		const elsewhere = { ...denial, id: 'd0', ref: 'checkout-api/main', summary: 'git push' };
		const blocked = createState({ denials: [elsewhere, denial] });

		expect(describeSessionState(blocked, 'store-front/main').kind).toBe('none');
		expect(
			readScreenDenial({ ...blocked, view: { kind: 'session', ref: 'store-front/main' } }),
		).toEqual(denial);
		expect(
			readScreenDenial({ ...blocked, view: { kind: 'session', ref: 'checkout-api/main' } }),
		).toEqual(elsewhere);
		expect(readScreenDenial({ ...blocked, view: { kind: 'active' } })).toBeNull();
	});
});

describe('toRestartAction', () => {
	it('a task restarts through its claim; any other session is activated', () => {
		expect(toRestartAction('store/main#3')).toEqual({ type: 'task_start', ref: 'store/main#3' });
		expect(toRestartAction('store/main')).toEqual({ type: 'activate', ref: 'store/main' });
	});
});
