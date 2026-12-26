// The workstream the Crew session works on, and its card opening beside by itself while that one
// installs: the installs and dev servers are followed without leaving the conversation.
import { useEffect, useMemo } from 'react';
import type { ApiSession } from '../../../api/schema.js';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { findFocus } from '../../crew/focus.js';
import type { CrewWorkstream } from '../../crew/types.js';
import { readWorkstreamState, type WorkstreamState } from '../../crew/workstreams.js';
import { toStreamItem } from '../adapt.js';
import { machineTitle } from '../look.js';
import { useOsActions, useOverview, usePane } from '../os-context.js';
import { useIsDictatingHere } from '../use-dictating.js';
import { withServers } from './failing.js';

const POLL_MS = 4_000;

// Opens the workstream's card beside the Crew session.
export const WORKSTREAM_ACTION = 'setup_card';

// The installs whose card opened already: once each, so one closed stays closed while it goes on.
const shown = new Set<string>();

export interface CrewFocus {
	ref: string;
	state: WorkstreamState | null;
}

// null: any other session, or Crew before it named a workstream.
export const useCrewFocus = (session: ApiSession): CrewFocus | null => {
	const { workstreams, machines } = useOverview();
	const { isSmall } = useOsActions();
	const { run, side } = usePane();
	const isDictating = useIsDictatingHere();
	const isCrew = session.kind === 'setup';
	const items = session.stream.items;
	const ref = useMemo(
		() =>
			isCrew
				? findFocus({
						stream: items.map(toStreamItem),
						targets: workstreams
							.filter((each) => !each.isChat)
							.map((each) => ({
								ref: each.ref,
								machineName: each.machine ? machineTitle(machines, each.machine) : null,
							})),
					})
				: null,
		[isCrew, items, workstreams, machines],
	);
	const list = useCrew<CrewWorkstream[]>(
		readMachine(ref ?? ''),
		ref ? { type: 'ls_workstreams', project: toLocalRef(ref).split('/')[0] ?? '' } : null,
		{ pollMs: POLL_MS },
	);
	const row = ref ? list.data?.find((each) => each.ref === toLocalRef(ref)) : undefined;
	const state = row
		? withServers(
				readWorkstreamState(row),
				workstreams.find((each) => each.ref === ref),
			)
		: null;
	const isInstalling = row?.installing ?? false;
	const isRead = row !== undefined;

	useEffect(() => {
		if (!ref || !isRead) {
			return;
		}

		if (!isInstalling) {
			shown.delete(ref);
		} else if (!shown.has(ref) && side === null && !isSmall && !isDictating) {
			shown.add(ref);
			run(WORKSTREAM_ACTION, { ref });
		}
	}, [ref, isRead, isInstalling, side, isSmall, isDictating]);

	return ref ? { ref, state } : null;
};
