// Home and a phone share their rules but list for themselves: held together here, with what the phone
// leaves out on purpose.
import { describe, expect, it } from 'bun:test';
import { createFixtureState, type FixtureContext } from '../../test/support/state.js';
import {
	listAsks,
	listDenials,
	listMachines,
	listSessions,
	listTasks,
	listWorkstreams,
	toApiAsk,
	toApiDenial,
} from '../api/read.js';
import type { Session, State } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import { createSession } from '../state/reducer.js';
import { listNeeds } from '../web/os/needs.js';
import { listPushNeeds } from './push-needs.js';

const REF = 'store-front/main';
const TASK = `${REF}#1`;
const REMOTE = 'vm1:signals/main';
const MACHINE = { id: 'vm1', name: 'Build box', refs: [REMOTE] };
const CRASHED = { status: 'stopped', error: 'exit code 1' } as const;

const stateOf = (context: FixtureContext = {}): State =>
	createFixtureState(context, 1_800_000_000_000);

const withSession = (state: State, ref: string, patch: Partial<Session>): State => ({
	...state,
	sessions: {
		...state.sessions,
		[ref]: {
			...(state.sessions[ref] ??
				createSession({ ref, label: ref, branch: '', cwd: '/w', dirs: [], isPinned: false })),
			...patch,
		},
	},
});

const withTask = (state: State, patch: Partial<TaskInfo> = {}): State => ({
	...state,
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
				...patch,
			},
		],
	},
});

const unreachable = (state: State): State => ({
	...state,
	machines: Object.fromEntries(
		Object.entries(state.machines).map(([id, machine]) => [
			id,
			{ ...machine, status: 'unreachable' as const },
		]),
	),
});

const refsOf = (refs: string[]): string[] => [...new Set(refs)].sort();

const onHome = (state: State): string[] =>
	refsOf(
		listNeeds({
			asks: listAsks(state).map(toApiAsk),
			denials: listDenials(state).map(toApiDenial),
			sessions: listSessions(state),
			workstreams: listWorkstreams(state),
			tasks: listTasks(state),
			machines: listMachines(state),
		}).map(({ screen }) => screen.ref),
	);

const onPhone = (state: State): string[] => refsOf(listPushNeeds(state).map(({ ref }) => ref));

describe('what needs the developer', () => {
	const handed = { handed: '2026-12-01T10:00:00Z' };

	it.each<[string, State, string[]]>([
		['a permission', stateOf({ ask: 'permission', askOn: REF }), [REF]],
		['a plan', stateOf({ ask: 'plan', askOn: REF }), [REF]],
		['a blocked call, its session idle', stateOf({ denied: REF }), [REF]],
		['a reply that asked', stateOf({ needs: REF }), [REF]],
		['Claude stopped by itself', withSession(stateOf(), REF, CRASHED), [REF]],
		['a waiting task', withTask(stateOf()), [TASK]],
		['a task handed over, stopped', withTask(withSession(stateOf(), TASK, CRASHED), handed), []],
		['nothing', stateOf(), []],
	])('%s → the same on Home and on a phone', (_name, state, refs) => {
		expect(onHome(state)).toEqual(refs);
		expect(onPhone(state)).toEqual(refs);
	});

	it.each<[string, State, string]>([
		["the developer's own act to confirm", stateOf({ ask: 'command', askOn: REF }), REF],
		[
			'a blocked call while its session still works',
			withSession(stateOf({ denied: REF }), REF, { status: 'running' }),
			REF,
		],
		[
			'one on a machine out of reach',
			unreachable(stateOf({ ask: 'permission', askOn: REMOTE, machine: MACHINE })),
			REMOTE,
		],
	])('%s → on Home alone', (_name, state, ref) => {
		expect(onHome(state)).toEqual([ref]);
		expect(onPhone(state)).toEqual([]);
	});
});
