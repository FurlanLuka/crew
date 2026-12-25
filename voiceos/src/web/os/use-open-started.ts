// Opens what was started from a card here, once crew lists it (started.ts).
import { useEffect, useRef, useState } from 'react';
import type { ViewPane } from '../../shared/os-protocol.js';
import { useOsActions, useOverview } from './os-context.js';
import { onStart, planStarted } from './started.js';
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
	const [pending, setPending] = useState<Pending | null>(null);

	mainNow.current = main;

	useEffect(
		() =>
			onStart((id, outcome) => {
				const from = mainNow.current?.id;

				switch (outcome.kind) {
					case 'starting':
						setPending(from ? { id, from, ref: null } : null);

						return;
					case 'started':
						setPending((now) => (now?.id === id ? { ...now, ref: outcome.ref } : now));

						return;
					case 'failed':
						setPending((now) => (now?.id === id ? null : now));

						if (outcome.text) {
							toast(outcome.text, 'needs');
						}
				}
			}),
		[toast],
	);

	const screen = main ? screenOfPane(main) : null;
	const plan = pending
		? planStarted({
				...pending,
				mainId: main?.id ?? null,
				shownRef: screen?.kind === 'session' ? screen.ref : null,
				isListed: sessions.some((each) => each.ref === pending.ref),
			})
		: null;

	// Asked again as the card reads itself anew: starting changes the list under it, and a click on what
	// it showed before is refused.
	useEffect(() => {
		if (plan === 'drop') {
			setPending(null);
		} else if (plan === 'open' && pending?.ref && main) {
			workspace.runAction(main.id, main.resultId, openByRefActionOf(pending.ref), {
				ref: pending.ref,
			});
		}
	}, [plan, pending?.ref, main?.id, main?.resultId, workspace]);
};
