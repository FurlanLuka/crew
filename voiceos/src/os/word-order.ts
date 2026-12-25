/** One utterance's place in line. `before` resolves once every utterance said earlier is done with. */
export interface WordSlot {
	before: Promise<void>;
	release: () => void;
}

/** Keeps utterances in the order they were said, however long each takes to understand. */
export class WordOrder {
	private last: Promise<void> = Promise.resolve();

	/** A slot not released holds everything after it: whoever reserves one releases it, whatever happens. */
	reserve(): WordSlot {
		const { promise, resolve } = Promise.withResolvers<void>();
		const before = this.last;

		this.last = before.then(() => promise);

		return { before, release: resolve };
	}
}
