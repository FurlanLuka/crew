// Where crew's first run stands on this page: getting ready, setting up the first project, or over.
// crew's server keeps it, so a reload or a restart goes on; what was pressed here holds even when it
// could not be kept, since the first run never holds Chat back.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { API_PREFIX, type ApiOsConfig } from '../../api/schema.js';

export type FirstRunPhase = 'new' | 'underway' | 'over';

export interface FirstRun {
	phase: FirstRunPhase;
	// Begun on this page, not gone on with after a reload.
	hasBegunHere: boolean;
	// Started again or left on this page: the address it was opened at is behind it.
	hasPressed: boolean;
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

interface ShownPhaseParams {
	pressed: FirstRunPhase | null;
	kept: Kept | null;
	// Chat has been on screen here.
	hasShownChat: boolean;
}

// What was pressed here wins. Chat once shown stays: a later read (the server had not heard from crew
// yet, or another tab started the setup) never puts the first run over it.
export const shownPhaseOf = ({ pressed, kept, hasShownChat }: ShownPhaseParams): FirstRunPhase =>
	pressed ?? (hasShownChat ? 'over' : phaseOf(kept));

// Either also starts a Crew that had found no Claude Code.
const keepFirstRun = (step: 'first-run' | 'onboarded'): void => {
	void fetch(`${API_PREFIX}/${step}`, { method: 'POST' }).catch(() => undefined);
};

export const useFirstRun = (kept: Kept | null): FirstRun => {
	const [pressed, setPressed] = useState<FirstRunPhase | null>(null);
	const [hasShownChat, setHasShownChat] = useState(false);
	const phase = shownPhaseOf({ pressed, kept, hasShownChat });
	const isChatShown = kept !== null && phase === 'over';

	useEffect(() => {
		if (isChatShown) {
			setHasShownChat(true);
		}
	}, [isChatShown]);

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
		() => ({
			phase,
			hasBegunHere: pressed === 'underway',
			hasPressed: pressed !== null,
			begin,
			leave,
			restart,
		}),
		[phase, pressed, begin, leave, restart],
	);
};
