// A crew setting changed on this page: every card that shows it reads it again (the Settings list and
// the card beside it read the same thing on their own).
import { useEffect } from 'react';

export type CrewSetting = 'phones' | 'discord';

const listeners = new Map<CrewSetting, Set<() => void>>();

export const noteCrewChange = (setting: CrewSetting): void => {
	for (const listener of listeners.get(setting) ?? []) {
		listener();
	}
};

// refresh: stable, as useCrew's is.
export const useCrewChange = (setting: CrewSetting, refresh: () => void): void => {
	useEffect(() => {
		const held = listeners.get(setting) ?? new Set();

		listeners.set(setting, held.add(refresh));

		return () => {
			held.delete(refresh);
		};
	}, [setting, refresh]);
};
