// What the Crew session is setting up right now, and its checks opening beside by themselves as it
// begins. Nothing at rest: Crew's card is about crew, never about one project.
import { useEffect, useMemo } from 'react';
import type { ApiSession } from '../../../api/schema.js';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { TOOL } from '../../../shared/os-tools.js';
import { useCrew } from '../../crew/api.js';
import { isJobOpen } from '../../crew/setup-checks.js';
import { findSetupJob, type SetupJob } from '../../crew/setup-job.js';
import type { CrewWorktree } from '../../crew/types.js';
import { toStreamItem } from '../adapt.js';
import { isWorking } from '../look.js';
import { useOsActions, usePane } from '../os-context.js';
import { useIsDictatingHere } from '../use-dictating.js';

const POLL_MS = 4_000;

// Opens the checks beside the Crew session.
export const CHECKS_ACTION = 'setup_checks';

// The jobs whose checks opened already: once each, so a card closed stays closed while it goes on.
const shown = new Set<string>();

export const useSetupJob = (session: ApiSession | null): SetupJob | null => {
	const items = session?.kind === 'setup' ? session.stream.items : null;

	return useMemo(() => (items ? findSetupJob(items.map(toStreamItem)) : null), [items]);
};

export interface CrewSetup {
	// It is being worked on, or something in it went wrong.
	isOpen: boolean;
	isBusy: boolean;
}

// null: any other session, or nothing set up here.
export const useCrewSetup = (session: ApiSession): CrewSetup | null => {
	const { isSmall } = useOsActions();
	const { run, side } = usePane();
	const isDictating = useIsDictatingHere();
	const job = useSetupJob(session);
	const isBusy = job?.isCurrent === true && isWorking(session);
	const worktrees = useCrew<CrewWorktree[]>(
		job?.machine ?? LOCAL_MACHINE,
		job ? { type: 'ls_worktrees' } : null,
		{ pollMs: POLL_MS },
	);
	const isOpen = job !== null && (isBusy || isJobOpen(worktrees.data ?? [], job));
	const jobId = isBusy ? (job?.id ?? null) : null;

	useEffect(() => {
		if (jobId && !shown.has(jobId) && side === null && !isSmall && !isDictating) {
			shown.add(jobId);
			run(CHECKS_ACTION);
		}
	}, [jobId, side, isSmall, isDictating]);

	return job && (isOpen || side === TOOL.setupChecks) ? { isOpen, isBusy } : null;
};
