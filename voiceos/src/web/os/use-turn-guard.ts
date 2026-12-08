// One run per click while generative-ui works on it: a button that starts something (a tool's run, a
// new task) is held from its click until the session server's turn for it is over, so a double click
// never runs it twice. A turn that never comes back lets go after a while.
import { useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { useCallback, useEffect, useRef, useState } from 'react';

const LET_GO_MS = 6_000;

export interface TurnGuard {
	isHeld: (key: string) => boolean;
	hold: (key: string, start: () => void) => void;
}

export const useTurnGuard = (): TurnGuard => {
	const { turn } = useWorkspace();
	const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
	// Read synchronously: two clicks in one frame see the first before React renders it.
	const now = useRef(new Set<string>());
	const sawWork = useRef(false);

	useEffect(() => {
		if (turn.phase !== 'idle') {
			sawWork.current = true;
		} else if (sawWork.current && now.current.size > 0) {
			sawWork.current = false;
			now.current.clear();
			setHeld(new Set());
		}
	}, [turn]);

	useEffect(() => {
		if (held.size === 0) {
			return;
		}

		const timer = setTimeout(() => {
			now.current.clear();
			setHeld(new Set());
		}, LET_GO_MS);

		return () => clearTimeout(timer);
	}, [held]);

	const hold = useCallback((key: string, start: () => void) => {
		if (now.current.has(key)) {
			return;
		}

		now.current.add(key);
		// Only a turn from here on is this click's: one still ending from an earlier click lets nothing go.
		sawWork.current = false;
		setHeld(new Set(now.current));
		start();
	}, []);

	return { isHeld: (key) => held.has(key), hold };
};
