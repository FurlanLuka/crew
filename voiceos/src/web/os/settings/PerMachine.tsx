// A setting each machine has of its own: the picker, then that machine's.
import { type ReactNode, useState } from 'react';
import { titleOf } from '../../crew/everywhere.js';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { MachinePicker } from '../crew/MachinePicker.js';
import { useCrewMachines } from '../crew/use-crew-machines.js';

export const PerMachine = ({
	children,
}: {
	children: (machine: string, title: string) => ReactNode;
}) => {
	const machines = useCrewMachines();
	const [machine, setMachine] = useState(LOCAL_MACHINE);

	return (
		<>
			<MachinePicker machines={machines} value={machine} onPick={setMachine} />
			{children(machine, titleOf(machines, machine))}
		</>
	);
};
