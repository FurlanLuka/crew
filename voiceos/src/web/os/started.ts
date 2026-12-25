// A session started here (activated from the Start card, or made there): the tab opens it once crew
// lists it, or says why it never came. Told by the mutation, which cannot open a card of its own beside
// the one it ran from, and may be answered before crew is done.
import { useSyncExternalStore } from 'react';

export type StartOutcome =
	// Asked for just now: where the developer is from here on is where it opens.
	| { kind: 'starting' }
	| { kind: 'started'; ref: string }
	// null: it was said already, as the answer to the click.
	| { kind: 'failed'; text: string | null };

type StartListener = (id: number, outcome: StartOutcome) => void;

const listeners = new Set<StartListener>();
let lastId = 0;

const note = (id: number, outcome: StartOutcome): void => {
	for (const listener of listeners) {
		listener(id, outcome);
	}
};

// One start, from its click to its end.
export interface Start {
	id: number;
	settle: (outcome: Exclude<StartOutcome, { kind: 'starting' }>) => void;
}

export const beginStart = (): Start => {
	lastId += 1;
	const id = lastId;

	note(id, { kind: 'starting' });

	return { id, settle: (outcome) => note(id, outcome) };
};

export const onStart = (listener: StartListener): (() => void) => {
	listeners.add(listener);

	return () => {
		listeners.delete(listener);
	};
};

// The plain session on its way, from its click until it opens or never will: a second one waits, however
// slow crew is. By its start's id, so an older one's end never lets a newer one go.
let making: number | null = null;
const makingListeners = new Set<() => void>();

const setMaking = (id: number | null): void => {
	making = id;

	for (const listener of makingListeners) {
		listener();
	}
};

export const holdPlain = (id: number): void => setMaking(id);

export const releasePlain = (id: number): void => {
	if (making === id) {
		setMaking(null);
	}
};

export const isMakingPlain = (): boolean => making !== null;

export const useIsMakingPlain = (): boolean =>
	useSyncExternalStore((listener) => {
		makingListeners.add(listener);

		return () => makingListeners.delete(listener);
	}, isMakingPlain);

interface StartedParams {
	// The big card it was started from, and the one in play now.
	from: string;
	mainId: string | null;
	// The session the big card shows.
	shownRef: string | null;
	// null: crew has not made it yet.
	ref: string | null;
	isListed: boolean;
}

// Opened only from where it was started: a developer who went elsewhere meanwhile stays there, and one
// already looking at it has nothing to open.
export const planStarted = ({
	from,
	mainId,
	shownRef,
	ref,
	isListed,
}: StartedParams): 'wait' | 'open' | 'drop' => {
	if (mainId !== from || (ref !== null && ref === shownRef)) {
		return 'drop';
	}

	return ref !== null && isListed ? 'open' : 'wait';
};
