import { describe, expect, it } from 'bun:test';
import { createFixtureState, type FixtureContext } from '../../test/support/state.js';
import type { Session, State } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import { createSession } from '../state/reducer.js';
import { canNeedAgain, listPushNeeds } from './push-needs.js';

const NOW = 1_800_000_000_000;
const REF = 'store-front/main';
const REMOTE = 'vm1:signals/main';
const TASK = `${REF}#1`;
const MACHINE = { id: 'vm1', name: 'Build box', refs: [REMOTE] };

const stateOf = (context: FixtureContext = {}): State => createFixtureState(context, NOW);

const withSession = (state: State, ref: string, patch: Partial<Session>): State => {
	const session =
		state.sessions[ref] ??
		createSession({ ref, label: ref, branch: '', cwd: '/w', dirs: [], isPinned: false });

	return { ...state, sessions: { ...state.sessions, [ref]: { ...session, ...patch } } };
};

const withTask = (state: State, patch: Partial<TaskInfo> = {}): State => ({
	...state,
	tasks: {
		...state.tasks,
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
				...patch,
			},
		],
	},
});

const withMachineAway = (state: State): State => ({
	...state,
	machines: Object.fromEntries(
		Object.entries(state.machines).map(([id, machine]) => [
			id,
			{ ...machine, status: 'unreachable' as const },
		]),
	),
});

const kindsOf = (state: State) => listPushNeeds(state).map(({ ref, kind }) => `${kind} ${ref}`);

describe('listPushNeeds', () => {
	it.each(['permission', 'question', 'plan'] as const)('a %s → told', (ask) =>
		expect(listPushNeeds(stateOf({ ask, askOn: REF }))).toEqual([
			{ id: 'ask:ask-1', ref: REF, kind: ask },
		]),
	);

	it.each(['command', 'redirect'] as const)("a %s, the developer's own act → not", (ask) =>
		expect(kindsOf(stateOf({ ask, askOn: REF }))).toEqual([]),
	);

	it('a secret → the session that holds it', () => {
		const state: State = {
			...stateOf(),
			asks: [
				{
					id: 's1',
					ref: REF,
					at: 1,
					kind: 'secret',
					to: 'checkout-api/main',
					what: 'KEY',
					requestId: 'r1',
				} as unknown as State['asks'][number],
			],
		};

		expect(kindsOf(state)).toEqual(['secret checkout-api/main']);
	});

	it('a blocked call → only once its session has stopped working', () => {
		const idle = stateOf({ denied: REF });

		expect(kindsOf(idle)).toEqual([`blocked ${REF}`]);
		expect(kindsOf(withSession(idle, REF, { status: 'running' }))).toEqual([]);
	});

	it('two blocked calls numbered alike, as after a restart → two needs', () => {
		const state = stateOf({ denied: REF });
		const [denial] = state.denials;
		const later = { ...state, denials: [{ ...denial!, at: denial!.at + 1 }] };

		expect(listPushNeeds(state)).toEqual([
			{ id: `denial:${REF}:${denial!.at}`, ref: REF, kind: 'blocked' },
		]);
		expect(listPushNeeds(later)[0]?.id).not.toBe(listPushNeeds(state)[0]?.id);
	});

	it('a reply that ended by asking → told; at work again, an old one → not', () => {
		const idle = stateOf({ needs: REF });

		expect(listPushNeeds(idle)).toEqual([
			{ id: `reply:${REF}:${idle.sessions[REF]?.needsUser?.at}`, ref: REF, kind: 'reply' },
		]);
		expect(kindsOf(withSession(idle, REF, { status: 'running' }))).toEqual([]);
	});

	it('Claude stopped by itself → told; stopped on purpose, or handed over → not', () => {
		const crashed = { status: 'stopped', error: 'exit code 1' } as const;

		expect(kindsOf(withSession(stateOf(), REF, crashed))).toEqual([`stopped ${REF}`]);
		expect(kindsOf(withSession(stateOf(), REF, { status: 'stopped' }))).toEqual([]);
		expect(kindsOf(withSession(stateOf({ inactive: [REF] }), REF, crashed))).toEqual([]);
		expect(
			kindsOf(withTask(withSession(stateOf(), TASK, crashed), { handed: '2026-12-01T10:00:00Z' })),
		).toEqual([]);
	});

	it('a task that needs you → told once its turn is over, its session made yet or not', () => {
		const waiting = withTask(stateOf());

		expect(kindsOf(waiting)).toEqual([`task ${TASK}`]);
		expect(kindsOf(withSession(waiting, TASK, { status: 'idle' }))).toEqual([`task ${TASK}`]);
		expect(kindsOf(withSession(waiting, TASK, { status: 'running' }))).toEqual([]);
		expect(kindsOf(withTask(stateOf(), { status: 'done' }))).toEqual([]);
		expect(kindsOf(withTask(stateOf(), { closed: '2026-12-01T10:00:00Z' }))).toEqual([]);
	});

	it('several of one session → the most pressing first', () => {
		const state = withTask(withSession(stateOf({ needs: TASK, extraRefs: [TASK] }), TASK, {}));

		expect(kindsOf(state)).toEqual([`reply ${TASK}`, `task ${TASK}`]);
	});

	it('another machine → told while it is connected, not while out of reach', () => {
		const state = stateOf({ ask: 'permission', askOn: REMOTE, machine: MACHINE });

		expect(kindsOf(state)).toEqual([`permission ${REMOTE}`]);
		expect(kindsOf(withMachineAway(state))).toEqual([]);
	});
});

describe('canNeedAgain', () => {
	const stopped = `stopped:${REF}`;
	const task = `task:${TASK}`;

	it('a crash → once the session runs again, never for being out of sight', () => {
		const crashed = withSession(stateOf(), REF, { status: 'stopped', error: 'x' });

		expect(canNeedAgain(crashed, stopped)).toBe(false);
		expect(
			canNeedAgain(
				withMachineAway(
					withSession(stateOf({ machine: MACHINE }), REMOTE, { status: 'stopped', error: 'x' }),
				),
				`stopped:${REMOTE}`,
			),
		).toBe(false);
		expect(canNeedAgain({ ...crashed, sessions: {} }, stopped)).toBe(false);
		expect(canNeedAgain(withSession(crashed, REF, { status: 'idle' }), stopped)).toBe(true);
	});

	it('a task → once it works again or says something else, not when it is only edited', () => {
		const waiting = withTask(stateOf());

		expect(canNeedAgain(waiting, task)).toBe(false);
		expect(canNeedAgain(withTask(stateOf(), { updated: '2026-12-02T10:00:00Z' }), task)).toBe(
			false,
		);
		expect(canNeedAgain(stateOf(), task)).toBe(false);
		expect(canNeedAgain(withTask(stateOf(), { status: 'working' }), task)).toBe(true);
		expect(canNeedAgain(withSession(waiting, TASK, { status: 'running' }), task)).toBe(true);
	});

	it('an ask, a blocked call, a reply → never: each has an id of its own', () => {
		expect(canNeedAgain(stateOf(), 'ask:ask-1')).toBe(false);
		expect(canNeedAgain(stateOf(), `denial:${REF}:1`)).toBe(false);
	});
});
