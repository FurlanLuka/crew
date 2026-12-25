// Opens what was started from a card here, once crew lists it (started.ts).
import { useEffect, useRef, useState } from 'react';
import type { ViewPane } from '../../shared/os-protocol.js';
import { useOsActions, useOverview } from './os-context.js';
import { onStart, planStarted, releasePlain } from './started.js';
import { screenOfPane } from './tools/screens.js';
import { openByRefActionOf } from './tools/session-tools.js';
import { useSessionClient } from './workspace/use-workspace.js';

interface Pending {
	id: number;
	from: string;
	ref: string | null;
}

export const useOpenStarted = (main: ViewPane | undefined): void => {
	const workspace = useSessionClient();
	const { sessions } = useOverview();
	const { toast } = useOsActions();
	const mainNow = useRef(main);
	// More than one can be on its way: a slow plain one, and another activated meanwhile.
	const [pending, setPending] = useState<Pending[]>([]);
	const pendingNow = useRef(pending);

	mainNow.current = main;
	pendingNow.current = pending;

	useEffect(
		() =>
			onStart((id, outcome) => {
				const from = mainNow.current?.id;
				const without = (all: Pending[]) => all.filter((each) => each.id !== id);

				switch (outcome.kind) {
					case 'starting':
						if (from) {
							setPending((all) => [...all, { id, from, ref: null }]);
						}

						return;
					case 'started':
						// Made after the developer went elsewhere: nothing will open, so nothing waits for it.
						if (!pendingNow.current.some((each) => each.id === id)) {
							releasePlain(id);
						}

						setPending((all) =>
							all.map((each) => (each.id === id ? { ...each, ref: outcome.ref } : each)),
						);

						return;
					case 'failed':
						setPending(without);

						if (outcome.text) {
							toast(outcome.text, 'needs');
						}
				}
			}),
		[toast],
	);

	const mainId = main?.id ?? null;
	const resultId = main?.resultId ?? null;
	const screen = main ? screenOfPane(main) : null;
	const shownRef = screen?.kind === 'session' ? screen.ref : null;

	// Asked again as the card reads itself anew: starting changes the list under it, and a click on what
	// it showed before is refused.
	useEffect(() => {
		const plans = pending.map((each) => ({
			...each,
			plan: planStarted({
				...each,
				mainId,
				shownRef,
				isListed: sessions.some((session) => session.ref === each.ref),
			}),
		}));
		const dropped = plans.filter((each) => each.plan === 'drop');

		if (dropped.length > 0) {
			for (const { id, ref } of dropped) {
				// One crew is still making is held until it answers.
				if (ref) {
					releasePlain(id);
				}
			}

			setPending((all) => all.filter((each) => !dropped.some(({ id }) => id === each.id)));

			return;
		}

		const next = plans.find((each) => each.plan === 'open');

		if (next?.ref && mainId && resultId) {
			workspace.runAction(mainId, resultId, openByRefActionOf(next.ref), { ref: next.ref });
		}
	}, [pending, sessions, mainId, resultId, shownRef, workspace]);
};
