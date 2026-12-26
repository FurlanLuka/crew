// The active set: which sessions run (shared/active.ts reads it).
import { canRun, isActive } from '../shared/active.js';
import { isKnownMachineRef, isReachable, readMachineTitle } from '../shared/machines.js';
import { SETUP_REF, isSetupRef, isTaskRef, machineOf } from '../shared/machine-ref.js';
import type { Input, State } from '../shared/protocol.js';
import type { Effect, ReducerResult } from './reducer.js';
import { settleAsksForSession } from './asks.js';
import { releaseRefs, startWorker, updateSession, withoutEffects } from './helpers.js';

const ACTIVE_INPUTS = ['activate', 'deactivate', 'active_loaded'] as const;

type ActiveInput = Extract<Input, { type: (typeof ACTIVE_INPUTS)[number] }>;

const ACTIVE_INPUT_SET = new Set<string>(ACTIVE_INPUTS);

export const isActiveInput = (input: Input): input is ActiveInput =>
	ACTIVE_INPUT_SET.has(input.type);

const isStartable = (state: State, ref: string): boolean =>
	state.sessions[ref]?.status === 'stopped' && isReachable(state, ref);

// Starts a session that may run (active, or the Crew session) and is present, stopped and
// reachable; anything else waits for that.
const startIfStopped = (state: State, ref: string): ReducerResult =>
	canRun(state, ref) && isStartable(state, ref) ? startWorker(state, ref) : withoutEffects(state);

// Stops a session and lets go of everything the server still holds for it: nothing it had waiting is
// asked or sent later. Its conversation stays in sessions.json for its next start. keepQueue:
// words waiting for it stay for its next start (a stop it did not ask for, on reconnect).
export const stopWorker = (
	state: State,
	ref: string,
	{ keepQueue = false } = {},
): ReducerResult => {
	const session = state.sessions[ref];

	if (!session) {
		return withoutEffects(state);
	}

	const settled = settleAsksForSession(state, ref, 'The session was stopped.');
	const released = releaseRefs(settled.state, (other) => other === ref);
	const stopped = updateSession(released, ref, (current) => ({
		...current,
		status: 'stopped',
		queue: keepQueue ? current.queue : [],
		draft: '',
		needsUser: null,
		compactingSince: null,
		allowOnce: null,
		currentSendId: null,
	}));
	const effects: Effect[] = [
		...settled.effects,
		...(session.status === 'stopped' ? [] : [{ type: 'worker_stop' as const, ref }]),
	];

	return { state: stopped, effects };
};

// How long an activation of a worktree the server has not listed yet waits for a list that has it:
// crew made it moments ago, so the next read has it; a remote's list comes on its own poll.
export const PENDING_ACTIVATION_MS = 60_000;

// A worktree crew has but the server has not listed yet: held, and crew is read again now.
const holdActivation = (
	state: State,
	input: Extract<ActiveInput, { type: 'activate' }>,
	at: number,
): ReducerResult => ({
	state: {
		...state,
		pendingActivations: [
			...state.pendingActivations.filter(
				(pending) => pending.ref !== input.ref && at - pending.at < PENDING_ACTIVATION_MS,
			),
			{ ref: input.ref, at },
		],
	},
	effects: [{ type: 'refresh_worktrees' }],
});

const activate = (
	state: State,
	input: Extract<ActiveInput, { type: 'activate' }>,
	at: number,
): ReducerResult => {
	const { ref } = input;

	// The Crew session always runs, so it never joins the set: activating it starts one that crashed.
	if (ref === SETUP_REF) {
		return startIfStopped(state, ref);
	}

	// A remote's setup session never runs. A task is never active: it runs while its workstream is known.
	if (!isKnownMachineRef(state, ref) || isSetupRef(ref) || isTaskRef(ref)) {
		return withoutEffects(state);
	}

	if (!state.sessions[ref]) {
		return holdActivation(state, input, at);
	}

	const added: State = isActive(state, ref) ? state : { ...state, active: [...state.active, ref] };

	return startIfStopped(added, ref);
};

const deactivate = (state: State, ref: string): ReducerResult => {
	// A ref that is not active (a setup session never is) has nothing to undo.
	if (!isActive(state, ref)) {
		return withoutEffects(state);
	}

	const removed: State = {
		...state,
		active: state.active.filter((kept) => kept !== ref),
	};

	return stopWorker(removed, ref);
};

// Every active session that is present, stopped and reachable is started, once.
const startActive = (state: State, refs: string[]): ReducerResult =>
	refs.reduce<ReducerResult>((result, ref) => {
		const next = startIfStopped(result.state, ref);

		return { state: next.state, effects: [...result.effects, ...next.effects] };
	}, withoutEffects(state));

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// This machine's own stop line only: another machine's, said in the same notice, stays.
const withoutStopLines = (notice: string | null, title: string): string =>
	(notice ?? '')
		.replace(
			new RegExp(
				`\\s*Stopped \\d+ sessions? on ${escapeRegExp(title)} that (?:isn't|aren't) active\\.`,
				'g',
			),
			'',
		)
		.trim();

// A machine's link came up: its active sessions run there, its inactive ones do not. Also how a
// deactivate made while it was out of reach reaches it.
export const matchMachine = (state: State, machine: string): ReducerResult => {
	const refs = state.order.filter((ref) => machineOf(ref) === machine);
	let result = startActive(
		state,
		refs.filter((ref) => canRun(state, ref)),
	);

	const running = refs.filter(
		(ref) => !canRun(result.state, ref) && result.state.sessions[ref]?.status !== 'stopped',
	);

	for (const ref of running) {
		const next = stopWorker(result.state, ref, { keepQueue: true });

		result = { state: next.state, effects: [...result.effects, ...next.effects] };
	}

	// A remote's setup session, left running by an earlier release, is no session the developer knows.
	const stopped = running.filter((ref) => !isSetupRef(ref));

	if (stopped.length === 0) {
		return result;
	}

	// Stopped without being asked: the page says why those sessions went quiet.
	const title = readMachineTitle(result.state, machine);
	const line =
		stopped.length === 1
			? `Stopped 1 session on ${title} that isn't active.`
			: `Stopped ${stopped.length} sessions on ${title} that aren't active.`;

	return {
		...result,
		state: {
			...result.state,
			// Added to what the page already says, which a notice nobody dismissed keeps; an earlier stop
			// line is replaced, so a link that keeps coming back never grows it.
			machineNotice: [withoutStopLines(result.state.machineNotice, title), line]
				.filter(Boolean)
				.join(' '),
		},
	};
};

export const reduceActive = (state: State, input: ActiveInput, at: number): ReducerResult => {
	switch (input.type) {
		case 'activate':
			return activate(state, input, at);

		case 'deactivate':
			return deactivate(state, input.ref);

		case 'active_loaded': {
			// The saved order first; one activated before the file was read follows it. A setup session
			// stored by an earlier release is dropped: it is never in the set.
			const active = [...new Set([...input.refs, ...state.active])].filter(
				(ref) => !isSetupRef(ref) && isKnownMachineRef(state, ref),
			);
			const loaded = { ...state, active };

			return startActive(loaded, listStartable(loaded));
		}
	}
};

// This Mac's active sessions and the Crew session: a remote's start when its link is up.
const listStartable = (state: State): string[] =>
	state.order.filter((ref) => machineOf(ref) === null && canRun(state, ref));

// Worktrees that just appeared: the active ones among them start (a refresh that failed at boot and
// succeeded later still starts them).
export const startAppeared = (before: State, after: State): ReducerResult =>
	startActive(
		after,
		after.order.filter(
			(ref) => !before.sessions[ref] && machineOf(ref) === null && canRun(after, ref),
		),
	);
