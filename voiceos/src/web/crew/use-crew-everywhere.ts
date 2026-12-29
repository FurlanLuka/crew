// One read on every machine within reach, each polled on its own, so a slow machine never holds the
// others back.
import { useEffect, useRef, useState } from 'react';
import type { SetupCommand } from '../../crew/commands.js';
import { type CrewReply, keepData, runCrew } from './api.js';

export interface MachineRead<T> {
	machine: string;
	// Its last good answer: a poll that fails after one leaves it, with the refusal in reply.
	data: T | null;
	// null: not answered yet.
	reply: CrewReply | null;
}

interface Options {
	// Left out: read once.
	pollMs?: number;
}

export const useCrewEverywhere = <T>(
	machines: string[],
	command: SetupCommand,
	{ pollMs }: Options = {},
): MachineRead<T>[] => {
	const [reads, setReads] = useState<Record<string, Omit<MachineRead<T>, 'machine'>>>({});
	const commandRef = useRef(command);
	const listed = machines.join(' ');
	const key = JSON.stringify(command);

	commandRef.current = command;

	useEffect(() => {
		let isAlive = true;
		const timers = new Map<string, ReturnType<typeof setTimeout>>();

		const read = async (machine: string) => {
			const reply = await runCrew(machine, commandRef.current);

			if (!isAlive) {
				return;
			}

			setReads((current) => ({
				...current,
				[machine]: { reply, data: keepData(current[machine]?.data ?? null, reply) },
			}));

			if (pollMs) {
				timers.set(
					machine,
					setTimeout(() => void read(machine), pollMs),
				);
			}
		};

		for (const machine of listed.split(' ').filter(Boolean)) {
			void read(machine);
		}

		return () => {
			isAlive = false;

			for (const timer of timers.values()) {
				clearTimeout(timer);
			}
		};
	}, [listed, key, pollMs]);

	return machines.map((machine) => ({
		machine,
		...(reads[machine] ?? { reply: null, data: null }),
	}));
};
