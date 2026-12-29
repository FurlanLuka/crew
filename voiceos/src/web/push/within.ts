// Something that may never answer, given only so long. Its signal says it was given up on, by the time
// or by who asked, so whatever answers later changes nothing more.
export const within = async <T>(
	ms: number,
	act: (signal: AbortSignal) => Promise<T>,
	outer?: AbortSignal,
): Promise<T> => {
	outer?.throwIfAborted();

	const givenUp = new AbortController();
	const stop = () => givenUp.abort(outer?.reason);
	const timer = setTimeout(() => givenUp.abort(new Error('took too long')), ms);

	outer?.addEventListener('abort', stop);

	try {
		return await Promise.race([
			act(givenUp.signal),
			new Promise<never>((_resolve, reject) => {
				givenUp.signal.addEventListener('abort', () => reject(givenUp.signal.reason));
			}),
		]);
	} finally {
		clearTimeout(timer);
		outer?.removeEventListener('abort', stop);
	}
};
