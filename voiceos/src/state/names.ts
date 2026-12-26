import { isSetupRef } from '../shared/machine-ref.js';
import { isKnownMachineRef, readGivenName } from '../shared/machines.js';
import type { Input, State } from '../shared/protocol.js';
import { normalizeName } from './refs.js';
import { MAX_NAME_LENGTH } from '../shared/fields.js';
import type { ReducerResult } from './reducer.js';
import { withoutEffects } from './helpers.js';

const NAME_INPUTS = ['rename_session', 'names_loaded'] as const;

type NameInput = Extract<Input, { type: (typeof NAME_INPUTS)[number] }>;

const NAME_INPUT_SET = new Set<string>(NAME_INPUTS);

export const isNameInput = (input: Input): input is NameInput => NAME_INPUT_SET.has(input.type);

// The ref already called this, as the developer names it — by the server's name or the one a plain
// session was made with; null when none is.
export const findNamedRef = (state: State, name: string): string | null => {
	const wanted = normalizeName(name);
	const refs = new Set([...Object.keys(state.names), ...Object.keys(state.sessions)]);

	return [...refs].find((ref) => normalizeName(readGivenName(state, ref) ?? '') === wanted) ?? null;
};

// A name is what sessions ask each other by: two sessions under one name would leave it guessing.
export const isNameTaken = (state: State, ref: string, name: string): boolean => {
	const owner = findNamedRef(state, name);

	return owner !== null && owner !== ref;
};

// A name as kept: spacing folded; "" is no name.
export const toSessionName = (raw: string): string =>
	raw.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH).trim();

const withoutName = (names: Record<string, string>, ref: string): Record<string, string> =>
	Object.fromEntries(Object.entries(names).filter(([named]) => named !== ref));

export const reduceName = (state: State, input: NameInput): ReducerResult => {
	switch (input.type) {
		case 'rename_session': {
			const name = toSessionName(input.name);

			if (!name) {
				return withoutEffects(
					state.names[input.ref] === undefined
						? state
						: { ...state, names: withoutName(state.names, input.ref) },
				);
			}

			// A name only for a session crew has, or one already named: its session out of reach or gone,
			// the name is still what the developer calls it by. A name no letter or digit survives in is no name.
			if (
				(!state.sessions[input.ref] && state.names[input.ref] === undefined) ||
				!normalizeName(name) ||
				state.names[input.ref] === name ||
				isNameTaken(state, input.ref, name)
			) {
				return withoutEffects(state);
			}

			return withoutEffects({ ...state, names: { ...state.names, [input.ref]: name } });
		}

		case 'names_loaded': {
			// A name given since boot wins over the saved one for that ref; a saved name now taken, or one
			// no letter or digit survives in, is dropped, and Crew's too: it keeps its own.
			let names = { ...state.names };

			for (const [ref, raw] of Object.entries(input.names)) {
				const name = toSessionName(raw);
				const probe = { ...state, names };

				if (
					names[ref] === undefined &&
					normalizeName(name) &&
					!isSetupRef(ref) &&
					isKnownMachineRef(state, ref) &&
					!isNameTaken(probe, ref, name)
				) {
					names = { ...names, [ref]: name };
				}
			}

			return withoutEffects({ ...state, names });
		}
	}
};
