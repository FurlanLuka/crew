// Other machines, read the same way by the server and the page.

import { LOCAL_MACHINE, machineOf, toLocalRef } from './machine-ref.js';
import type { MachineConfig, State } from './protocol.js';

// What ssh is given as its destination: a host alias or user@host, never something it would read as
// an option.
export const isValidHost = (host: string): boolean =>
	/^[A-Za-z0-9_][A-Za-z0-9._@-]{0,199}$/.test(host);

export interface MachinesDiff {
	start: MachineConfig[];
	stop: string[];
}

// A rename changes only what is said and shown: the link to that machine stays up.
export const diffMachines = (previous: MachineConfig[], next: MachineConfig[]): MachinesDiff => {
	const hostOf = new Map(previous.map((machine) => [machine.id, machine.host]));
	const nextIds = new Set(next.map((machine) => machine.id));

	return {
		start: next.filter((machine) => hostOf.get(machine.id) !== machine.host),
		stop: previous
			.filter(
				(machine) =>
					!nextIds.has(machine.id) ||
					next.find((other) => other.id === machine.id)?.host !== machine.host,
			)
			.map((machine) => machine.id),
	};
};

export const toMachineConfigs = (state: State): MachineConfig[] =>
	Object.values(state.machines).map(({ id, host, name }) => ({ id, host, name }));

// What a machine is called, this Mac included: the one spelling for the server and the page.
export const readMachineTitle = (state: State, machine: string): string =>
	machine === LOCAL_MACHINE ? 'This Mac' : (state.machines[machine]?.name ?? machine);

// Only a connected machine takes what the reducer decides to send; this Mac always does.
export const isMachineReachable = (state: State, machine: string): boolean =>
	state.machines[machine]?.status === 'connected';

export const isReachable = (state: State, ref: string): boolean => {
	const machine = machineOf(ref);

	return machine === null || isMachineReachable(state, machine);
};

export const readMachineName = (state: State, ref: string): string | null => {
	const machine = machineOf(ref);

	return machine ? (state.machines[machine]?.name ?? machine) : null;
};

// This Mac, or a machine the state knows: an active ref or a name of any other machine has nowhere to show.
export const isKnownMachineRef = (state: State, ref: string): boolean => {
	const machine = machineOf(ref);

	return machine === null || Boolean(state.machines[machine]);
};

// The name the developer gave a session: the server's own, else the one a plain session was made with —
// said and matched like a name either way.
export const readGivenName = (state: State, ref: string): string | undefined =>
	state.names[ref] ?? state.sessions[ref]?.chatName;

// What the session that sets crew up is called: never "Crew", as a workstream can be called crew.
export const CREW_LABEL = 'Setup';

// The one reading of what a session is called: the developer's own name for it, else crew's label.
export const readSessionLabel = (state: State, ref: string): string =>
	state.names[ref] ?? state.sessions[ref]?.label ?? toLocalRef(ref);
