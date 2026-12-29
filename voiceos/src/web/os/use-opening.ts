// Which card is in play when nobody chose one, and the address that follows it: a fresh workspace opens
// where the address says, else on Home; closing the last card lands on Home, never an empty stage.
import { useEffect, useRef } from 'react';
import type { ViewPane } from '../../shared/os-protocol.js';
import { isPhonePath } from '../phone.js';
import { HOME_SCREEN, type Screen, screenPath } from './nav.js';
import { addressRootRef } from './OsWorkspace.js';
import type { OpeningAddress } from './use-address.js';
import { openingOf } from './tools/opening.js';
import { ROOT } from './tools/registry.js';
import { screenOfPane } from './tools/screens.js';
import { useRootChip } from './use-root-chip.js';
import { useSessionClient, useWorkspace } from './workspace/use-workspace.js';

interface UseOpeningParams {
	main: ViewPane | undefined;
	address: OpeningAddress;
	// The first project is being set up: Crew is what is in play.
	isSettingUp: boolean;
}

export const useOpening = ({
	main,
	address: { screen: address, isWaiting },
	isSettingUp,
}: UseOpeningParams): void => {
	const { connection, view } = useWorkspace();
	const workspace = useSessionClient();
	const roots = useRootChip();
	const hasStarted = useRef(false);

	// A kept workspace opens on the address when it names another screen than the one in play.
	useEffect(() => {
		if (hasStarted.current || isWaiting || connection !== 'open' || !view) {
			return;
		}

		hasStarted.current = true;

		const inPlay = view.groups[0]?.panes[0];
		const opening = openingOf({
			start: address ?? HOME_SCREEN,
			address,
			inPlay: inPlay ? screenOfPane(inPlay) : null,
			hasPane: Boolean(inPlay),
			builtFor: addressRootRef(),
		});

		if (opening?.kind === 'root') {
			roots.run(opening.id);
		} else if (opening && inPlay) {
			workspace.runAction(inPlay.id, inPlay.resultId, opening.actionId, { ref: opening.ref });
		}
	}, [connection, view, address, isWaiting, roots, workspace]);

	// Only once a card has shown, so the opening above is never raced, and once per emptying until the
	// chip is taken.
	const hadPane = useRef(false);

	useEffect(() => {
		if (main) {
			hadPane.current = true;

			return;
		}

		if (!hadPane.current || connection !== 'open' || !view || view.pendingLabel) {
			return;
		}

		hadPane.current = !roots.run(isSettingUp ? ROOT.crew : ROOT.home);
	}, [main, connection, view, roots, isSettingUp]);

	// The address follows the big card, so a reload or a link lands on it. A phone's link does too: the
	// saved app starts at its own address again, key and all.
	useEffect(() => {
		// A reload meanwhile still asks for it.
		if (isWaiting) {
			return;
		}

		const path = screenPath(main ? screenOfPane(main) : null);

		if (
			(location.pathname.startsWith('/chat') || isPhonePath(location.pathname)) &&
			location.pathname !== path
		) {
			// The state stays: on a phone it holds the entry the phone's back pops.
			history.replaceState(history.state, '', path);
		}
	}, [main, isWaiting]);
};
