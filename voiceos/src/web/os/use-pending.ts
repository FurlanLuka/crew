// One click at a time per action: a button whose request is on its way is disabled until it is
// answered, so a double click never adds two tasks or runs a tool twice.
import { useCallback, useRef, useState } from 'react';

export interface Pending {
	isPending: (key: string) => boolean;
	run: <T>(key: string, task: () => Promise<T>) => Promise<T | undefined>;
}

export const usePending = (): Pending => {
	const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
	// Read synchronously: two clicks in one frame see the first before React renders it.
	const held = useRef(new Set<string>());

	const run = useCallback(
		async <T>(key: string, task: () => Promise<T>): Promise<T | undefined> => {
			if (held.current.has(key)) {
				return undefined;
			}

			held.current.add(key);
			setPending(new Set(held.current));

			try {
				return await task();
			} finally {
				held.current.delete(key);
				setPending(new Set(held.current));
			}
		},
		[],
	);

	return { isPending: (key) => pending.has(key), run };
};
