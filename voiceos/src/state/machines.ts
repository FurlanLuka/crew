import { machineOf } from '../shared/machine-ref.js';
import { isReachable, readMachineTitle } from '../shared/machines.js';
import type {
	Input,
	Machine,
	MachineConfig,
	QueuedMessage,
	Session,
	Stamped,
	State,
} from '../shared/protocol.js';
import type { Effect, ReducerResult } from './reducer.js';
import {
	dispatchQueueHead,
	pushNotice,
	isWorkerUp,
	releaseRefs,
	startWorker,
	updateSession,
	withoutEffects,
} from './helpers.js';
import { matchMachine } from './active.js';
import { canChooseMode, readMode, toSdkMode } from '../shared/modes.js';
import { canRun } from '../shared/active.js';

const MACHINE_INPUTS = [
	'machines',
	'machine_status',
	'machine_resynced',
	'machine_notice',
	'dismiss_machine_notice',
] as const;

type MachineInput = Extract<Input, { type: (typeof MACHINE_INPUTS)[number] }>;

const MACHINE_INPUT_SET = new Set<string>(MACHINE_INPUTS);

export const isMachineInput = (input: Input): input is MachineInput =>
	MACHINE_INPUT_SET.has(input.type);

export type ReduceInner = (state: State, stamped: Stamped) => ReducerResult;

// What a change to the machines could not do, for the page: the latest replaces the one before.
const withNotice = (state: State, text: string): ReducerResult =>
	withoutEffects({ ...state, machineNotice: text });

// A removed machine's sessions leave this crew server; they keep running there.
const dropMachineSessions = (state: State, removed: string[]): State => {
	if (removed.length === 0) {
		return state;
	}

	const isKept = (ref: string): boolean => !removed.includes(machineOf(ref) ?? '');
	const sessions = Object.fromEntries(
		Object.entries(state.sessions).filter(([ref]) => isKept(ref)),
	);

	return {
		...releaseRefs(state, (ref) => !isKept(ref)),
		sessions,
		order: state.order.filter(isKept),
		active: state.active.filter(isKept),
		names: Object.fromEntries(Object.entries(state.names).filter(([ref]) => isKept(ref))),
		colors: Object.fromEntries(Object.entries(state.colors).filter(([ref]) => isKept(ref))),
		modes: Object.fromEntries(Object.entries(state.modes).filter(([ref]) => isKept(ref))),
		asks: state.asks.filter((ask) => isKept(ask.ref)),
		devServers: Object.fromEntries(Object.entries(state.devServers).filter(([ref]) => isKept(ref))),
		devStarting: state.devStarting.filter(isKept),
		attachments: Object.fromEntries(
			Object.entries(state.attachments).filter(([ref]) => isKept(ref)),
		),
	};
};

const applyConfigs = (state: State, configs: MachineConfig[], at: number): State => {
	const machines: Record<string, Machine> = {};

	for (const config of configs) {
		const existing = state.machines[config.id];

		machines[config.id] =
			existing && existing.host === config.host
				? { ...existing, name: config.name }
				: { ...config, status: 'connecting', detail: null, since: at };
	}

	const removed = Object.keys(state.machines).filter((id) => !machines[id]);

	const dropped = dropMachineSessions({ ...state, machines }, removed);
	const waiting = removed.filter((id) =>
		Object.entries(state.sessions).some(
			([ref, session]) => machineOf(ref) === id && session.queue.length > 0,
		),
	);

	if (waiting.length === 0) {
		return dropped;
	}

	const names = waiting.map((id) => state.machines[id]?.name ?? id).join(', ');

	return {
		...dropped,
		machineNotice: `Removed ${names}. Messages waiting for it were dropped.`,
	};
};

interface ResyncParams {
	state: State;
	id: string;
	inputs: Input[];
	stamped: Stamped;
	reduceInner: ReduceInner;
}

const resync = ({ state, id, inputs, stamped, reduceInner }: ResyncParams): ReducerResult => {
	const machine = state.machines[id];

	if (!machine) {
		return withoutEffects(state);
	}

	let next: State = {
		...state,
		machines: { ...state.machines, [id]: { ...machine, status: 'syncing' } },
	};
	const effects: Effect[] = [];

	inputs.forEach((inner, index) => {
		const result = reduceInner(next, { ...stamped, id: `${stamped.id}:${index}`, input: inner });

		next = result.state;
		effects.push(...result.effects);
	});

	next = {
		...next,
		machines: {
			...next.machines,
			[id]: { ...machine, status: 'connected', detail: null, since: stamped.at },
		},
	};

	// What waited while it was out of reach goes now: one message per idle session, and a stopped
	// session with words waiting is started for them (its start sends the first).
	for (const ref of next.order) {
		const session = next.sessions[ref];

		// An inactive session's words wait for it to be activated: matchMachine stops it below.
		if (machineOf(ref) !== id || !session || !canRun(next, ref)) {
			continue;
		}

		const moved =
			session.status === 'idle'
				? dispatchQueueHead(next, ref, { ...stamped, id: `${stamped.id}:drain` })
				: session.status === 'stopped' && session.queue.length > 0
					? startWorker(next, ref)
					: null;

		if (moved) {
			next = moved.state;
			effects.push(...moved.effects);
		}
	}

	// Its active sessions run there and its inactive ones do not, whatever its snapshot said.
	const matched = matchMachine(next, id);

	// A mode switch the link dropped (the main restarted before the remote took it) is put right:
	// each running session there is told its mode again. A session starting now has it already.
	const modes = matched.state.order.flatMap((ref): Effect[] => {
		return machineOf(ref) === id &&
			isWorkerUp(matched.state.sessions[ref]?.status) &&
			canChooseMode(matched.state, ref)
			? [{ type: 'worker_set_mode', ref, mode: toSdkMode(readMode(matched.state, ref)) }]
			: [];
	});

	return { state: matched.state, effects: [...effects, ...matched.effects, ...modes] };
};

export const reduceMachine = (
	state: State,
	input: MachineInput,
	stamped: Stamped,
	reduceInner: ReduceInner,
): ReducerResult => {
	switch (input.type) {
		case 'machines':
			return withoutEffects(applyConfigs(state, input.machines, stamped.at));

		case 'machine_notice':
			return withNotice(state, input.text);

		case 'dismiss_machine_notice':
			return withoutEffects({ ...state, machineNotice: null });

		case 'machine_status': {
			const machine = state.machines[input.id];

			// connected comes only from machine_resynced, once its snapshot is applied.
			if (!machine || input.status === 'connected') {
				return withoutEffects(state);
			}

			return withoutEffects({
				...state,
				machines: {
					...state.machines,
					[input.id]: {
						...machine,
						status: input.status,
						detail: input.detail ?? null,
						since: machine.status === input.status ? machine.since : stamped.at,
					},
				},
			});
		}

		case 'machine_resynced':
			return resync({ state, id: input.id, inputs: input.inputs, stamped, reduceInner });
	}
};

// The ref an action works on, to decide whether its machine can take it: null for one that is not
// gated. The chat API asks it too (api/act.ts), so it refuses what this reducer would.
export const readActionRef = (state: State, input: Input): string | null => {
	switch (input.type) {
		case 'send':
		case 'interrupt':
		case 'promote_queued':
		case 'dev_start':
		case 'dev_stop':
		case 'dev_restart':
		case 'fix_dev_servers':
			return input.ref;
		case 'answer_permission':
		case 'answer_question':
		case 'decline_question':
		case 'answer_plan':
		case 'answer_command':
		case 'answer_redirect':
			return state.asks.find((ask) => ask.id === input.askId)?.ref ?? null;
		case 'allow_denied':
			return state.denials.find((denial) => denial.id === input.denialId)?.ref ?? null;
		default:
			return null;
	}
};

export const queueUntilBack = (
	state: State,
	input: { ref: string; text: string; note?: string | undefined },
	stamped: Stamped,
): State => {
	const message: QueuedMessage = {
		id: stamped.id,
		text: input.text,
		at: stamped.at,
		...(input.note ? { note: input.note } : {}),
	};

	return updateSession(state, input.ref, (session: Session) => ({
		...session,
		needsUser: null,
		queue: [...session.queue, message],
	}));
};

// Only a connected machine takes what the reducer sends. Words wait in its queue; anything else is
// refused with a notice, since what it acts on (a turn, an ask) may have moved on by the time it is back.
export const guardUnreachable = (
	state: State,
	input: Input,
	stamped: Stamped,
): ReducerResult | null => {
	const ref = readActionRef(state, input);

	if (!ref || isReachable(state, ref) || !state.sessions[ref]) {
		return null;
	}

	if (input.type === 'send') {
		return withoutEffects(queueUntilBack(state, input, stamped));
	}

	const name = readMachineTitle(state, machineOf(ref) ?? '');

	return withoutEffects(
		pushNotice({
			state,
			ref,
			text: `${name} is out of reach right now: not done.`,
			stamped,
			suffix: 'unreachable',
		}),
	);
};
