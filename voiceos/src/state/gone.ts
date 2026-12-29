// A workstream crew no longer has under its name: removed, or renamed. What this crew server keeps by the
// name goes with it, or follows it to the new one.
import { baseRef, isSetupRef, machineOf } from '../shared/machine-ref.js';
import type { Observation, State } from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { withoutEffects } from './helpers.js';

type GoneInput = Extract<Observation, { type: 'workstream_gone' }>;

interface Move {
	from: string;
	to: string;
}

// The ref, or a task's of it, under the new name; any other as it is.
const moveRef = ({ from, to }: Move, ref: string): string =>
	baseRef(ref) === from ? `${to}${ref.slice(from.length)}` : ref;

// What is still kept under the new name is of one that had it before: it gives way.
const moveKeys = <T>(move: Move, record: Record<string, T>): Record<string, T> =>
	Object.fromEntries(
		Object.entries(record)
			.filter(([ref]) => baseRef(ref) !== move.to)
			.map(([ref, value]) => [moveRef(move, ref), value]),
	);

const moveList = (move: Move, refs: string[]): string[] => [
	...new Set(refs.map((ref) => moveRef(move, ref))),
];

// What was said shows on under the new name, a task's too, and the words that waited still go.
const moveSessions = (move: Move, state: State): State['sessions'] => {
	const sessions = { ...state.sessions };

	for (const [ref, old] of Object.entries(state.sessions)) {
		const to = moveRef(move, ref);
		const next = sessions[to];

		if (to === ref || !next) {
			continue;
		}

		sessions[ref] = { ...old, queue: [] };
		sessions[to] = {
			...next,
			queue: [...old.queue, ...next.queue],
			...(next.stream.length === 0 ? { stream: old.stream, requests: old.requests } : {}),
		};
	}

	return sessions;
};

const follow = (state: State, move: Move): State => ({
	...state,
	modes: moveKeys(move, state.modes),
	names: moveKeys(move, state.names),
	colors: moveKeys(move, state.colors),
	attachments: moveKeys(move, state.attachments),
	active: moveList(move, state.active),
	sessions: moveSessions(move, state),
});

const dropKeys = <T>(ref: string, record: Record<string, T>): Record<string, T> =>
	Object.fromEntries(Object.entries(record).filter(([kept]) => baseRef(kept) !== ref));

// Nothing of it is left for one made again under the name: above all not what it was allowed to do.
const forget = (state: State, ref: string): State => ({
	...state,
	modes: dropKeys(ref, state.modes),
	names: dropKeys(ref, state.names),
	colors: dropKeys(ref, state.colors),
	active: state.active.filter((kept) => kept !== ref),
});

// This Mac's workstreams something is kept of here, whether or not they ever had a conversation.
export const listKept = ({ modes, names, colors, active }: State): string[] => {
	const refs = [...[modes, names, colors].flatMap((kept) => Object.keys(kept)), ...active].map(
		baseRef,
	);

	return [...new Set(refs)].filter((ref) => machineOf(ref) === null && !isSetupRef(ref));
};

interface ReduceGoneParams {
	state: State;
	input: GoneInput;
	activate: (state: State, ref: string) => ReducerResult;
}

export const reduceGone = ({ state, input, activate }: ReduceGoneParams): ReducerResult => {
	const { ref, movedTo } = input;

	if (movedTo === null) {
		return withoutEffects(forget(state, ref));
	}

	const followed = follow(state, { from: ref, to: movedTo });

	return state.active.includes(ref) ? activate(followed, movedTo) : withoutEffects(followed);
};
