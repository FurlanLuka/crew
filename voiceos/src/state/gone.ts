// A workstream crew no longer has under its name: removed, or renamed. What this crew server keeps by the
// name goes with it, or follows it to the new one.
import { baseRef } from '../shared/machine-ref.js';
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

// What is kept under the new name already wins.
const moveKeys = <T>(move: Move, record: Record<string, T>): Record<string, T> => {
	const entries = Object.entries(record);
	const isMoved = ([ref]: [string, T]): boolean => moveRef(move, ref) !== ref;

	return Object.fromEntries([
		...entries.filter(isMoved).map(([ref, value]) => [moveRef(move, ref), value]),
		...entries.filter((entry) => !isMoved(entry)),
	]);
};

const moveList = (move: Move, refs: string[]): string[] => [
	...new Set(refs.map((ref) => moveRef(move, ref))),
];

// The conversation shows on under the new name, when its session is still here and the new one is empty.
const moveStream = ({ from, to }: Move, state: State): State['sessions'] => {
	const old = state.sessions[from];
	const next = state.sessions[to];

	return old && next && next.stream.length === 0
		? { ...state.sessions, [to]: { ...next, stream: old.stream, requests: old.requests } }
		: state.sessions;
};

const follow = (state: State, move: Move): State => ({
	...state,
	modes: moveKeys(move, state.modes),
	names: moveKeys(move, state.names),
	active: moveList(move, state.active),
	groups: state.groups.map((group) => ({ ...group, refs: moveList(move, group.refs) })),
	sessions: moveStream(move, state),
});

// A mode is what the developer allowed that session: one made again under the name starts in Auto. Its name
// and its place among the active ones stay the developer's.
const forget = (state: State, ref: string): State => ({
	...state,
	modes: Object.fromEntries(Object.entries(state.modes).filter(([kept]) => baseRef(kept) !== ref)),
});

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
