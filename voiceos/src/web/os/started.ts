// What came of a session started here (activated from the Start card, or made there): the tab opens it
// once crew lists it, or says why it never came. Told by the mutation, which cannot open a card of its
// own beside the one it ran from, and may be answered before crew is done.
export type StartOutcome = { kind: 'started'; ref: string } | { kind: 'failed'; text: string };

type StartListener = (outcome: StartOutcome) => void;

const listeners = new Set<StartListener>();

export const noteStart = (outcome: StartOutcome): void => {
	for (const listener of listeners) {
		listener(outcome);
	}
};

export const onStart = (listener: StartListener): (() => void) => {
	listeners.add(listener);

	return () => {
		listeners.delete(listener);
	};
};
