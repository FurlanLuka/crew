// What the changelog's cards share in this tab: the search each workstream's list was left on and whether
// its unfinished work was unfolded (an entry opened from it goes back to it), a count that moves with
// every correction, so the cards read again, and the moment the big card should scroll to.
import { useSyncExternalStore } from 'react';
import type { Moment, SearchScope } from '../../crew/changelog.js';

export interface KeptSearch {
	typed: string;
	scope: SearchScope;
}

export interface Jump {
	moment: Moment;
	// Counted up by every ask, so the same moment asked twice scrolls twice.
	id: number;
}

const NO_SEARCH: KeptSearch = { typed: '', scope: 'workstream' };

const searches = new Map<string, KeptSearch>();
const unfolded = new Set<string>();
const listeners = new Set<() => void>();
let corrections = 0;
let jump: Jump | null = null;
let jumps = 0;

const tell = (): void => {
	for (const listener of listeners) {
		listener();
	}
};

const subscribe = (listener: () => void): (() => void) => {
	listeners.add(listener);

	return () => {
		listeners.delete(listener);
	};
};

export const keepSearch = (workstream: string, search: KeptSearch): void => {
	searches.set(workstream, search);
	tell();
};

export const useKeptSearch = (workstream: string): KeptSearch =>
	useSyncExternalStore(subscribe, () => searches.get(workstream) ?? NO_SEARCH);

export const toggleLeft = (workstream: string): void => {
	if (!unfolded.delete(workstream)) {
		unfolded.add(workstream);
	}

	tell();
};

export const useIsLeftUnfolded = (workstream: string): boolean =>
	useSyncExternalStore(subscribe, () => unfolded.has(workstream));

export const noteCorrection = (): void => {
	corrections += 1;
	tell();
};

export const useCorrections = (): number => useSyncExternalStore(subscribe, () => corrections);

export const askJump = (moment: Moment): void => {
	jumps += 1;
	jump = { moment, id: jumps };
	tell();
};

export const endJump = (id: number): void => {
	if (jump?.id === id) {
		jump = null;
		tell();
	}
};

// The jump asked of one session, until it is done.
export const useJump = (ref: string): Jump | null =>
	useSyncExternalStore(subscribe, () => (jump?.moment.ref === ref ? jump : null));
