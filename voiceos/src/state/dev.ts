import type { Input, State } from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { withoutEffects } from './helpers.js';

const DEV_INPUTS = [
	'dev_start',
	'dev_restart',
	'dev_stop',
	'dev_servers',
	'fix_dev_servers',
] as const;

type DevInput = Extract<Input, { type: (typeof DEV_INPUTS)[number] }>;

const DEV_INPUT_SET = new Set<string>(DEV_INPUTS);

export const isDevInput = (input: Input): input is DevInput => DEV_INPUT_SET.has(input.type);

export const reduceDev = (state: State, input: DevInput): ReducerResult => {
	switch (input.type) {
		case 'dev_start':
		case 'dev_restart': {
			if (!state.sessions[input.ref]) {
				return withoutEffects(state);
			}

			const action = input.type === 'dev_start' ? 'start' : 'restart';
			const devStarting = state.devStarting.includes(input.ref)
				? state.devStarting
				: [...state.devStarting, input.ref];

			return {
				state: { ...state, devStarting },
				effects: [{ type: 'dev', ref: input.ref, action }],
			};
		}

		case 'dev_stop': {
			if (!state.sessions[input.ref]) {
				return withoutEffects(state);
			}

			const { [input.ref]: _stopped, ...devServers } = state.devServers;

			return {
				state: {
					...state,
					devServers,
					devStarting: state.devStarting.filter((startingRef) => startingRef !== input.ref),
				},
				effects: [{ type: 'dev', ref: input.ref, action: 'stop' }],
			};
		}

		case 'dev_servers': {
			const { [input.ref]: _previous, ...otherServers } = state.devServers;
			const devServers =
				input.servers.length > 0 ? { ...otherServers, [input.ref]: input.servers } : otherServers;
			const devStarting = input.isSettled
				? state.devStarting.filter((startingRef) => startingRef !== input.ref)
				: state.devStarting;

			return withoutEffects({ ...state, devServers, devStarting });
		}

		// Only servers that failed are fixed, whatever the caller named.
		case 'fix_dev_servers': {
			const failed = (state.sessions[input.ref] ? (state.devServers[input.ref] ?? []) : [])
				.filter((server) => server.state === 'died' || server.state === 'not listening')
				.map((server) => server.name)
				.filter((name) => input.servers.includes(name));

			if (failed.length === 0) {
				return withoutEffects(state);
			}

			return {
				state,
				effects: [{ type: 'fix_dev', ref: input.ref, servers: failed }],
			};
		}
	}
};
