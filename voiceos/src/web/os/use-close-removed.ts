// A session whose workstream is gone leaves the page, rather than taking words nothing works on. Missing
// from the list proves nothing (crew can fail to read one row), so its own crew is asked by name first.
import { useEffect, useMemo, useState } from 'react';
import { saysNoWorkstream } from '../../shared/crew-lines.js';
import type { ViewPane } from '../../shared/os-protocol.js';
import {
	baseRef,
	isSetupRef,
	isTaskRef,
	LOCAL_MACHINE,
	machineOf,
	toLocalRef,
} from '../../shared/machine-ref.js';
import { runCrew } from '../crew/api.js';
import { type Overview, useOsActions, useOverview } from './os-context.js';
import { screenOfPane } from './tools/screens.js';
import { useSessionClient } from './workspace/use-workspace.js';

const ASK_AGAIN_MS = 5_000;

type Lists = Pick<Overview, 'sessions' | 'isLoaded' | 'error'>;
type ShownPane = Pick<ViewPane, 'tool' | 'args'>;

const workstreamOf = (pane: ShownPane | undefined): string | null => {
	const screen = pane ? screenOfPane(pane) : null;

	return screen?.kind === 'session' && !isSetupRef(screen.ref) ? baseRef(screen.ref) : null;
};

// The workstreams the panes show that the list does not have.
export const listMissing = (
	panes: (ShownPane | undefined)[],
	{ sessions, isLoaded, error }: Lists,
): string[] => {
	if (!isLoaded || error !== null) {
		return [];
	}

	const missing = panes
		.map(workstreamOf)
		.filter((ref) => ref !== null)
		.filter((ref) => !sessions.some((session) => session.ref === ref));

	return [...new Set(missing)];
};

const askRemoved = async (ref: string): Promise<boolean> => {
	const reply = await runCrew(machineOf(ref) ?? LOCAL_MACHINE, {
		type: 'show',
		ref: toLocalRef(ref),
	});

	// Its machine was removed, and its workstreams with it.
	return ('reason' in reply && reply.reason === 'unknown_machine') || saysNoWorkstream(reply);
};

// The missing ones their crew says it does not have, each as soon as it is known.
export const useRemoved = (missing: string[]): string[] => {
	const [confirmed, setConfirmed] = useState<string[]>([]);
	const key = missing.join('\n');

	useEffect(() => {
		const refs = key ? key.split('\n') : [];
		const timers = new Set<ReturnType<typeof setTimeout>>();
		let isStopped = false;

		setConfirmed((known) => known.filter((ref) => refs.includes(ref)));

		const ask = async (ref: string): Promise<void> => {
			const isRemoved = await askRemoved(ref);

			if (isStopped) {
				return;
			}

			if (isRemoved) {
				setConfirmed((known) => [...new Set([...known, ref])]);

				return;
			}

			const timer = setTimeout(() => {
				timers.delete(timer);
				void ask(ref);
			}, ASK_AGAIN_MS);

			timers.add(timer);
		};

		for (const ref of refs) {
			void ask(ref);
		}

		return () => {
			isStopped = true;

			for (const timer of timers) {
				clearTimeout(timer);
			}
		};
	}, [key]);

	return useMemo(() => confirmed.filter((ref) => key.split('\n').includes(ref)), [confirmed, key]);
};

export const withoutRemoved = <G extends { panes: ShownPane[] }>(
	groups: G[],
	removed: string[],
): G[] => groups.filter(({ panes: [main] }) => !removed.includes(workstreamOf(main) ?? ''));

// Closes the card in play once its workstream is removed, and answers which of the shown ones are.
export const useCloseRemoved = (groups: { panes: ViewPane[] }[]): string[] => {
	const workspace = useSessionClient();
	const overview = useOverview();
	const { toast } = useOsActions();
	const removed = useRemoved(
		listMissing(
			groups.map(({ panes: [main] }) => main),
			overview,
		),
	);
	const main = groups[0]?.panes[0];
	const ref = workstreamOf(main);
	const gone = main && ref !== null && removed.includes(ref) ? main : null;
	const goneId = gone?.id;
	const name = gone && ref !== null && isTaskRef(String(gone.args.ref)) ? ref : gone?.title;

	useEffect(() => {
		if (goneId) {
			workspace.close(goneId);
			toast(`${name} is no longer in crew, so its session closed.`);
		}
	}, [goneId, name, workspace, toast]);

	return removed;
};
