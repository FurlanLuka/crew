import { describe, expect, it } from 'bun:test';
import type { Input, PendingAsk, SessionStatus, State, WorktreeInfo } from '../shared/protocol.js';
import { createInitialState, createSession } from './reducer.js';
import { planTypedSend, type TypedSendPlan } from './typed-send.js';

const worktree = (ref: string): WorktreeInfo => ({
	ref,
	label: ref,
	branch: '',
	cwd: '/w',
	dirs: [],
	isPinned: false,
});

const MAIN = 'store-front/main';
const TASK = 'store-front/main#3';
const REMOTE = 'vm1:checkout-api/main';
const INACTIVE = 'checkout-api/main';
const SETUP = 'setup';

const PERMISSION: PendingAsk = {
	id: 'p1',
	ref: MAIN,
	at: 1,
	kind: 'permission',
	toolName: 'Bash',
	summary: 'run git push',
	input: { command: 'git push' },
	suggestions: [],
};

interface StateParams {
	status?: SessionStatus;
	asks?: PendingAsk[];
	isRemoteUp?: boolean;
}

const stateWith = ({ status = 'idle', asks = [], isRemoteUp = true }: StateParams = {}): State => {
	const refs = [MAIN, TASK, REMOTE, INACTIVE, SETUP];

	return {
		...createInitialState(),
		sessions: Object.fromEntries(
			refs.map((ref) => [ref, { ...createSession(worktree(ref)), status }]),
		),
		order: [MAIN, REMOTE, INACTIVE],
		active: [MAIN, REMOTE],
		asks,
		machines: {
			vm1: {
				id: 'vm1',
				host: 'vm1',
				name: 'build box',
				status: isRemoteUp ? 'connected' : 'unreachable',
				detail: null,
				since: 0,
			},
		},
	};
};

const send = (ref: string, text: string, aside = false): Input => ({
	type: 'send',
	ref,
	text,
	...(aside ? { aside: true as const } : {}),
});

const CASES: [string, State, string, string, TypedSendPlan][] = [
	[
		'an active session → sent, trimmed',
		stateWith(),
		MAIN,
		' run it ',
		{ ok: true, inputs: [send(MAIN, 'run it')], isQueued: false },
	],
	['blank words → refused', stateWith(), MAIN, '   ', { ok: false, reason: 'empty' }],
	[
		'no such session → refused',
		stateWith(),
		'nope/main',
		'hi',
		{ ok: false, reason: 'no_session' },
	],
	[
		'"by the way" to a working session → aside',
		stateWith({ status: 'running' }),
		MAIN,
		'by the way, which port?',
		{ ok: true, inputs: [send(MAIN, 'by the way, which port?', true)], isQueued: false },
	],
	[
		'"yes" while a permission waits → refused',
		stateWith({ status: 'blocked', asks: [PERMISSION] }),
		MAIN,
		'yes',
		{ ok: false, reason: 'ask_waiting' },
	],
	[
		'an inactive workstream → queued and activated',
		stateWith(),
		INACTIVE,
		'hi',
		{
			ok: true,
			inputs: [send(INACTIVE, 'hi'), { type: 'activate', ref: INACTIVE }],
			isQueued: true,
		},
	],
	[
		'a task → sent, never activated',
		stateWith(),
		TASK,
		'hi',
		{ ok: true, inputs: [send(TASK, 'hi')], isQueued: false },
	],
	[
		'a setup session → sent, never activated',
		stateWith(),
		SETUP,
		'hi',
		{ ok: true, inputs: [send(SETUP, 'hi')], isQueued: false },
	],
	[
		'an active session out of reach → sent, kept in its queue',
		stateWith({ isRemoteUp: false }),
		REMOTE,
		'hi',
		{ ok: true, inputs: [send(REMOTE, 'hi')], isQueued: true },
	],
];

describe('planTypedSend', () => {
	it.each(CASES)('%s', (_name, state, ref, text, plan) =>
		expect(planTypedSend(state, ref, text)).toEqual(plan),
	);

	it('a task whose workstream is gone → refused', () => {
		const state = stateWith();
		const { [MAIN]: _main, ...sessions } = state.sessions;

		expect(planTypedSend({ ...state, sessions }, TASK, 'hi')).toEqual({
			ok: false,
			reason: 'task_gone',
		});
	});
});
