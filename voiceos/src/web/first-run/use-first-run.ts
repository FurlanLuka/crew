// Where crew's first run stands on this page: getting ready, setting up the first project, or over.
// crew's server keeps it, so a reload or a restart goes on; what was pressed here holds even when it
// could not be kept, since the first run never holds Chat back.
import { useCallback, useMemo, useState } from 'react';
import { API_PREFIX, type ApiOsConfig } from '../../api/schema.js';

export type FirstRunPhase = 'new' | 'underway' | 'over';

export interface FirstRun {
	phase: FirstRunPhase;
	// Begun on this page, not gone on with after a reload.
	hasBegunHere: boolean;
	begin: () => void;
	leave: () => void;
	restart: () => void;
}

type Kept = Pick<ApiOsConfig, 'isOnboarded' | 'isSettingUp'>;

// What crew's server keeps, as a phase; nothing read yet shows no first run.
export const phaseOf = (kept: Kept | null): FirstRunPhase => {
	if (kept?.isSettingUp) {
		return 'underway';
	}

	return kept?.isOnboarded === false ? 'new' : 'over';
};

// Either also starts a Crew that had found no Claude Code.
export const keepFirstRun = (step: 'first-run' | 'onboarded'): void => {
	void fetch(`${API_PREFIX}/${step}`, { method: 'POST' }).catch(() => undefined);
};

export const useFirstRun = (kept: Kept | null): FirstRun => {
	const [pressed, setPressed] = useState<FirstRunPhase | null>(null);
	const phase = pressed ?? phaseOf(kept);

	const begin = useCallback(() => {
		setPressed('underway');
		keepFirstRun('first-run');
	}, []);

	const leave = useCallback(() => {
		setPressed('over');
		keepFirstRun('onboarded');
	}, []);

	const restart = useCallback(() => setPressed('new'), []);

	return useMemo(
		() => ({ phase, hasBegunHere: pressed === 'underway', begin, leave, restart }),
		[phase, pressed, begin, leave, restart],
	);
};
