// One read on every machine within reach, each polled on its own, so a slow machine never holds the
// others back.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupCommand } from '../../crew/commands.js';
import { type CrewReply, readCrewData, runCrew } from './api.js';

export interface MachineRead<T> {
	machine: string;
	data: T | null;
	// null: not answered yet.
	reply: CrewReply | null;
}

export interface UseCrewEverywhere<T> {
	reads: MachineRead<T>[];
	refresh: () => void;
}

interface Options {
	pollMs: number;
}

export const useCrewEverywhere = <T>(
	machines: string[],
	command: SetupCommand,
	{ pollMs }: Options,
): UseCrewEverywhere<T> => {
	const [replies, setReplies] = useState<Record<string, CrewReply>>({});
	const [tick, setTick] = useState(0);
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

			setReplies((current) => ({ ...current, [machine]: reply }));
			timers.set(
				machine,
				setTimeout(() => void read(machine), pollMs),
			);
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
	}, [listed, key, pollMs, tick]);

	const refresh = useCallback(() => setTick((value) => value + 1), []);

	return {
		reads: machines.map((machine) => {
			const reply = replies[machine] ?? null;

			return { machine, reply, data: readCrewData<T>(reply) };
		}),
		refresh,
	};
};
