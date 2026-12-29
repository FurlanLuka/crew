// Every machine crew runs on, this Mac first, as the pages and forms list them.
import { useMemo } from 'react';
import type { ApiMachine } from '../../../api/schema.js';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import type { CrewMachine } from '../../crew/everywhere.js';
import { isOffline } from '../../../api/needs.js';
import { machineTitle } from '../look.js';
import { useOverview } from '../os-context.js';

export const toCrewMachines = (machines: ApiMachine[]): CrewMachine[] => [
	{ id: LOCAL_MACHINE, title: machineTitle(machines, null), isOffline: false },
	...machines.map((machine) => ({
		id: machine.id,
		title: machine.name,
		isOffline: isOffline(machines, machine.id),
	})),
];

export const useCrewMachines = (): CrewMachine[] => {
	const { machines } = useOverview();

	return useMemo(() => toCrewMachines(machines), [machines]);
};

export const useReachable = (machines: CrewMachine[]): string[] =>
	useMemo(() => machines.filter((each) => !each.isOffline).map((each) => each.id), [machines]);
