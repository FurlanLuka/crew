// A machine came back (or the main restarted): its snapshot, turned into the inputs that bring the
// main's picture of that machine in line. No event from the gap is replayed; the recap tells it.

import { isTaskRef, joinRef, machineOf } from '../shared/machine-ref.js';
import { isSdkAsk, type Observation, type State } from '../shared/protocol.js';
import type { Snapshot } from './protocol.js';

export interface ResyncPlan {
	inputs: Observation[];
	// Sessions whose turn ended while out of reach, for the recap.
	finished: string[];
}

const GAP_NOTICE = 'Reconnected. What it did while out of reach is not shown here.';
const LOST_NOTICE = 'It stopped while its machine was out of reach.';

const isWorking = (status: string | undefined): boolean =>
	status === 'running' || status === 'blocked';

export const planResync = (state: State, machine: string, snapshot: Snapshot): ResyncPlan => {
	// First: what a removed one was allowed must be forgotten before one made again under its name starts.
	const inputs: Observation[] = (snapshot.gone ?? []).map(({ ref, movedTo }) => ({
		type: 'workstream_gone',
		ref: joinRef(machine, ref),
		movedTo: movedTo === null ? null : joinRef(machine, movedTo),
	}));
	const finished: string[] = [];
	const seen = new Set<string>();

	for (const remote of snapshot.sessions) {
		const ref = joinRef(machine, remote.ref);
		const session = state.sessions[ref];

		seen.add(ref);

		if (!session || remote.status === 'starting') {
			continue;
		}

		const wasWorking = isWorking(session.status);

		if (session.status === 'stopped' || session.status === 'starting') {
			inputs.push({ type: 'session_started', ref });
		}

		// Listed once at its start, which a main that restarted since never heard.
		if (remote.commands) {
			inputs.push({ type: 'commands_listed', ref, commands: remote.commands });
		}

		// The meter's last reading: a main that restarted has none until the next turn.
		if (remote.context) {
			inputs.push({ type: 'context_usage', ref, ...remote.context });
		}

		if (remote.model) {
			inputs.push({ type: 'session_model', ref, model: remote.model });
		}

		if (remote.models) {
			inputs.push({ type: 'models_listed', ref, models: remote.models });
		}

		if (remote.status === 'running') {
			if (!wasWorking) {
				inputs.push({ type: 'turn_started', ref });
			}

			if (wasWorking) {
				inputs.push({ type: 'session_notice', ref, text: GAP_NOTICE });
			}

			continue;
		}

		const { lastTurn } = remote;

		// A turn the main never saw end: one it was waiting on, or one after a turn it knows. A main
		// that just started knows none, and old turns are no news to it.
		const isNews =
			lastTurn !== null &&
			lastTurn.id !== session.lastTurnId &&
			(wasWorking || session.lastTurnId !== null);

		if (lastTurn && isNews) {
			inputs.push({
				type: 'turn_ended',
				ref,
				costUsd: lastTurn.costUsd,
				text: lastTurn.text,
				turnId: lastTurn.id,
			});
			finished.push(ref);
		} else if (wasWorking) {
			// Idle there with no newer turn: the turn the main thought ran is over, with nothing to tell.
			inputs.push({ type: 'turn_ended', ref, costUsd: 0, text: '' });
		}
	}

	// Running here, gone there: that machine's server restarted and its session with it. Every
	// session, tasks' too (they are not in the list's order).
	for (const ref of Object.keys(state.sessions)) {
		const session = state.sessions[ref];

		if (machineOf(ref) !== machine || seen.has(ref) || !session || session.status === 'stopped') {
			continue;
		}

		// A task's Claude that had nothing left to do lost nothing: its next words start it again, where an
		// active session is started here at once. With words, a question or a sub-agent waiting, it is said.
		const isAtRest =
			isTaskRef(ref) &&
			session.status === 'idle' &&
			session.queue.length === 0 &&
			session.needsUser === null &&
			session.subagents.length === 0;

		inputs.push({ type: 'worker_exited', ref, error: isAtRest ? null : LOST_NOTICE });
	}

	const remoteAsks = snapshot.asks.map((ask) => ({
		...ask,
		id: joinRef(machine, ask.id),
		ref: joinRef(machine, ask.ref),
	}));
	const remoteAskIds = new Set(remoteAsks.map((ask) => ask.id));
	const knownAskIds = new Set(state.asks.map((ask) => ask.id));

	for (const ask of state.asks) {
		// The server's own held asks live here, not there.
		if (machineOf(ask.ref) === machine && isSdkAsk(ask) && !remoteAskIds.has(ask.id)) {
			inputs.push({ type: 'ask_closed', askId: ask.id });
		}
	}

	for (const ask of remoteAsks) {
		if (!knownAskIds.has(ask.id)) {
			inputs.push({ type: 'ask_opened', ask });
		}
	}

	const asking = new Set(
		snapshot.asides.map((aside) => `${joinRef(machine, aside.ref)} ${aside.itemId}`),
	);

	for (const ref of Object.keys(state.sessions)) {
		if (machineOf(ref) !== machine) {
			continue;
		}

		for (const item of state.sessions[ref]?.stream ?? []) {
			if (item.kind === 'aside' && item.status === 'asking' && !asking.has(`${ref} ${item.id}`)) {
				inputs.push({
					type: 'aside_settled',
					ref,
					itemId: item.id,
					question: item.question,
					status: 'failed',
					answer: null,
				});
			}
		}
	}

	return { inputs, finished };
};
