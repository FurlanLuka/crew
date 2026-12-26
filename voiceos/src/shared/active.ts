// Which sessions run. Active: the server runs its Claude. Inactive: no process — browsable on the
// page, where it can be activated. The one reading of the set: nothing else reads state.active.
import { baseRef, isSetupRef, isTaskRef, readMachine } from './machine-ref.js';
import type { PendingAsk, State } from './protocol.js';

// A setup session (this Mac's "setup", a remote's "vm1:setup") is never active: it lives in Set up,
// where the developer types to it.
export const isActive = (state: State, ref: string): boolean =>
	!isSetupRef(ref) && state.active.includes(ref);

// Whether the server keeps a session's Claude running: an active one, a machine's setup session,
// which runs for Set up's chat, or a task of a workstream it knows (a task runs when it is started,
// never by the active set). Only the lifecycle sites (start, stop, resync, delivery) ask this;
// everything else asks isActive.
export const canRun = (state: State, ref: string): boolean =>
	isSetupRef(ref) ||
	isActive(state, ref) ||
	(isTaskRef(ref) && Boolean(state.sessions[baseRef(ref)]));

// The active sessions crew has, in the developer's order.
export const listActiveRefs = (state: State): string[] =>
	state.active.filter((ref) => !isSetupRef(ref) && state.sessions[ref]);

// The worktrees a name reaches or the page activates, in the page's order: every session but the setup
// sessions, on one machine (LOCAL_MACHINE for this Mac) or, with null, on every machine.
export const listVoiceRefsOn = (state: State, machine: string | null): string[] =>
	state.order.filter(
		(ref) => !isSetupRef(ref) && (machine === null || readMachine(ref) === machine),
	);

// The active sessions in the page's order (state.order).
export const listActiveInOrder = (state: State): string[] =>
	state.order.filter((ref) => isActive(state, ref));

// The asks the cockpit shows: a setup session's are answered in Set up's chat.
export const listOpenAsks = (state: State): PendingAsk[] =>
	state.asks.filter((ask) => !isSetupRef(ask.ref));
