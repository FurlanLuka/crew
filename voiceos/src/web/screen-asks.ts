// What the session on screen waits on, as the page shows it: the ask docked above the bar and the
// state row under a session's header. Pure: the components only draw what these return.
import { listOpenAsks } from '../shared/active.js';
import { isReachable, readMachineTitle } from '../shared/machines.js';
import { isTaskRef, machineOf } from '../shared/machine-ref.js';
import type { Action, Denial, PendingAsk, State } from '../shared/protocol.js';

// What one session waits on, whoever draws it: Set up's chat reads its setup session's ask here.
export const readSessionAsk = (state: State, ref: string): PendingAsk | null =>
	state.asks.find((ask) => ask.ref === ref) ?? null;

// Docked above the bar: only the screen's session's ask (another session's waits on its own screen),
// and never a setup session's, which belongs to Set up's chat.
export const readScreenAsk = (state: State): PendingAsk | null => {
	const { view } = state;

	return view.kind === 'session'
		? (listOpenAsks(state).find((ask) => ask.ref === view.ref) ?? null)
		: null;
};

// A call auto mode blocked on the session on screen: docked above the bar with its answers, like
// a permission it asks for.
export const readScreenDenial = (state: State): Denial | null => {
	const { view } = state;

	return view.kind === 'session'
		? (state.denials.find((denial) => denial.ref === view.ref) ?? null)
		: null;
};

// A crashed session's Restart: a task starts through its claim, never the active set.
export const toRestartAction = (ref: string): Action =>
	isTaskRef(ref) ? { type: 'task_start', ref } : { type: 'activate', ref };

export type SessionState =
	| { kind: 'dropped'; machine: string; detail: string | null }
	| { kind: 'crashed'; error: string }
	| { kind: 'none' };

// The row under a session's header: what's wrong, with the way out. What it waits on, a blocked
// call included, is docked above the bar instead (readScreenAsk, readScreenDenial).
export const describeSessionState = (state: State, ref: string): SessionState => {
	const machine = machineOf(ref);

	if (machine && !isReachable(state, ref)) {
		return {
			kind: 'dropped',
			machine: readMachineTitle(state, machine),
			detail: state.machines[machine]?.detail ?? null,
		};
	}

	const session = state.sessions[ref];

	if (session?.status === 'stopped' && session.error) {
		return { kind: 'crashed', error: session.error };
	}

	return { kind: 'none' };
};
