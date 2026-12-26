// Back is a way through what was open, not undo: it walks back the groups that were in play, each
// once, so it runs out (back-stack.ts). Undoing a change is ⌘Z or a toast's Undo. A phone's own back
// (Android's gesture, Safari's edge swipe) is Back too.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewPane, WorkspaceView } from '../../shared/os-protocol.js';
import { usePhoneHistory } from '../use-phone-history.js';
import { backTarget, followCentre } from './back-stack.js';
import { screenPath } from './nav.js';
import { useOsActions } from './os-context.js';
import { screenOfPane } from './tools/screens.js';
import { useSessionClient, useWorkspace } from './workspace/use-workspace.js';

interface UseBackParams {
	centre: WorkspaceView['groups'][number] | undefined;
	main: ViewPane | undefined;
}

export const useBack = ({ centre, main }: UseBackParams) => {
	const { view } = useWorkspace();
	const workspace = useSessionClient();
	const { isSmall } = useOsActions();
	const [stack, setStack] = useState<string[]>([]);
	const isBacking = useRef(false);
	const centreId = centre?.id ?? null;
	const liveIds = (view?.groups ?? []).map((group) => group.id).join(' ');

	useEffect(() => {
		const isBack = isBacking.current;

		isBacking.current = false;
		setStack((current) => followCentre(current, centreId, isBack, new Set(liveIds.split(' '))));
	}, [centreId, liveIds]);

	const target = backTarget(stack);
	const back = useCallback(() => {
		if (target) {
			isBacking.current = true;
			workspace.focus(target);
		}
	}, [workspace, target]);

	const mainNow = useRef(main);

	mainNow.current = main;
	usePhoneHistory(isSmall && target ? 1 : 0, back, () =>
		history.replaceState(
			history.state,
			'',
			screenPath(mainNow.current ? screenOfPane(mainNow.current) : null),
		),
	);

	return { target, back };
};
