// The color the developer gave a session, by full ref: this crew server's own, like its name.
import { toSessionColor } from '../shared/colors.js';
import { isSetupRef, isTaskRef } from '../shared/machine-ref.js';
import { isKnownMachineRef } from '../shared/machines.js';
import type { Input, State } from '../shared/protocol.js';
import { withoutEffects } from './helpers.js';
import type { ReducerResult } from './reducer.js';

const COLOR_INPUTS = ['set_color', 'colors_loaded'] as const;

type ColorInput = Extract<Input, { type: (typeof COLOR_INPUTS)[number] }>;

const COLOR_INPUT_SET = new Set<string>(COLOR_INPUTS);

export const isColorInput = (input: Input): input is ColorInput => COLOR_INPUT_SET.has(input.type);

// A task takes its workstream's color, and Setup has none.
const canHaveColor = (ref: string): boolean => !isSetupRef(ref) && !isTaskRef(ref);

const setColor = (state: State, ref: string, raw: string | null): State => {
	if (raw === null) {
		if (state.colors[ref] === undefined) {
			return state;
		}

		const { [ref]: _cleared, ...colors } = state.colors;

		return { ...state, colors };
	}

	const color = toSessionColor(raw);

	if (!color || !state.sessions[ref] || !canHaveColor(ref) || state.colors[ref] === color) {
		return state;
	}

	return { ...state, colors: { ...state.colors, [ref]: color } };
};

// A color given since boot wins over the saved one. One of a machine out of reach is kept, one of a
// machine no longer listed is dropped.
const mergeLoaded = (state: State, loaded: Record<string, string>): State => {
	const kept = Object.entries(loaded).flatMap(([ref, raw]) => {
		const color = toSessionColor(raw);

		return color && canHaveColor(ref) && isKnownMachineRef(state, ref) ? [[ref, color]] : [];
	});

	return { ...state, colors: { ...Object.fromEntries(kept), ...state.colors } };
};

export const reduceColor = (state: State, input: ColorInput): ReducerResult => {
	switch (input.type) {
		case 'set_color':
			return withoutEffects(setColor(state, input.ref, input.color));

		case 'colors_loaded':
			return withoutEffects(mergeLoaded(state, input.colors));
	}
};
