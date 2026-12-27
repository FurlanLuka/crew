// A session whose workstream is gone leaves the page, rather than taking words nothing works on. Missing
// from the list proves nothing (crew can fail to read one row), so its own crew is asked by name first.
import { useEffect, useMemo, useState } from 'react';
import { readGone } from '../../shared/crew-lines.js';
import type { ViewPane } from '../../shared/os-protocol.js';
import {
	baseRef,
	isSetupRef,
	isTaskRef,
	joinRef,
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

export interface GoneRef {
	ref: string;
	// What it is called now; null: removed.
	movedTo: string | null;
}

type ShowReply = Awaited<ReturnType<typeof runCrew>>;

// What its crew's answer says became of it; null: it is there, or crew did not say.
export const goneOf = (ref: string, reply: ShowReply): GoneRef | null => {
	// Its machine was removed, and its workstreams with it.
	if ('reason' in reply && reply.reason === 'unknown_machine') {
		return { ref, movedTo: null };
	}

	const gone = readGone(reply);

	return gone && { ref, movedTo: gone.movedTo && joinRef(machineOf(ref), gone.movedTo) };
};

const askGone = async (ref: string): Promise<GoneRef | null> =>
	goneOf(
		ref,
		await runCrew(machineOf(ref) ?? LOCAL_MACHINE, { type: 'show', ref: toLocalRef(ref) }),
	);

// The missing ones their crew says it does not have, each as soon as it is known.
export const useGone = (missing: string[]): GoneRef[] => {
	const [confirmed, setConfirmed] = useState<GoneRef[]>([]);
	const key = missing.join('\n');

	useEffect(() => {
		const refs = key ? key.split('\n') : [];
		const timers = new Set<ReturnType<typeof setTimeout>>();
		let isStopped = false;

		setConfirmed((known) => known.filter(({ ref }) => refs.includes(ref)));

		const ask = async (ref: string): Promise<void> => {
			const gone = await askGone(ref);

			if (isStopped) {
				return;
			}

			if (gone) {
				setConfirmed((known) => [...known.filter((each) => each.ref !== ref), gone]);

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

	return useMemo(
		() => confirmed.filter(({ ref }) => key.split('\n').includes(ref)),
		[confirmed, key],
	);
};

export const withoutRemoved = <G extends { panes: ShownPane[] }>(
	groups: G[],
	gone: GoneRef[],
): G[] => groups.filter(({ panes: [main] }) => !gone.some(({ ref }) => ref === workstreamOf(main)));

// Closes the card in play once its workstream is removed or renamed, and answers which of the shown ones are.
export const useCloseRemoved = (groups: { panes: ViewPane[] }[]): GoneRef[] => {
	const workspace = useSessionClient();
	const overview = useOverview();
	const { toast } = useOsActions();
	const gone = useGone(
		listMissing(
			groups.map(({ panes: [main] }) => main),
			overview,
		),
	);
	const main = groups[0]?.panes[0];
	const ref = workstreamOf(main);
	const found = gone.find((each) => each.ref === ref);
	const goneId = found && main?.id;
	const name = isTaskRef(String(main?.args.ref)) ? ref : main?.title;
	const movedTo = found?.movedTo ?? null;

	useEffect(() => {
		if (goneId) {
			workspace.close(goneId);
			toast(
				movedTo === null
					? `${name} is no longer in crew, so its session closed.`
					: `${toLocalRef(ref ?? '')} is called ${toLocalRef(movedTo)} now. Open it from Sessions.`,
			);
		}
	}, [goneId, name, ref, movedTo, workspace, toast]);

	return gone;
};
