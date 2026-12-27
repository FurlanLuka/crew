// What the Crew session is setting up right now, and its checks opening beside by themselves as it
// begins. Nothing at rest: Crew's card is about crew, never about one project.
import { useEffect, useMemo } from 'react';
import type { ApiSession } from '../../../api/schema.js';
import type { StreamItem } from '../../../shared/protocol.js';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { TOOL } from '../../../shared/os-tools.js';
import { useCrew } from '../../crew/api.js';
import { isJobUnsettled } from '../../crew/setup-checks.js';
import { findSetupJob, joinStream, settleJob, type SetupJob } from '../../crew/setup-job.js';
import type { CrewWorktree } from '../../crew/types.js';
import { toStreamItem } from '../adapt.js';
import { isWorking } from '../look.js';
import { useOsActions, usePane } from '../os-context.js';
import { useIsDictatingHere } from '../use-dictating.js';

const POLL_MS = 4_000;
// Nothing of it is being worked on: only a failure left behind is looked for.
const REST_POLL_MS = 15_000;

// Opens the checks beside the Crew session.
export const CHECKS_ACTION = 'setup_checks';

// Its checks opened already for what Crew does now: once, so a card closed stays closed while it goes on.
let hasShown = false;
// Crew's lines as read so far, with those that have left the page.
let kept: StreamItem[] = [];

export const useSetupJob = (session: ApiSession | null): SetupJob | null => {
	const items = session?.kind === 'setup' ? session.stream.items : null;

	const job = useMemo(() => {
		if (!items) {
			return null;
		}

		kept = joinStream(kept, items.map(toStreamItem));

		return findSetupJob(kept);
	}, [items]);
	const worktrees = useCrew<CrewWorktree[]>(
		job?.machine ?? LOCAL_MACHINE,
		job?.unproven ? { type: 'ls_worktrees' } : null,
		{ pollMs: POLL_MS },
	);

	return useMemo(() => job && settleJob(job, worktrees.data), [job, worktrees.data]);
};

// What Crew does now is this.
export const isJobBusy = (job: SetupJob | null, session: ApiSession | null): boolean =>
	job?.isCurrent === true && session !== null && isWorking(session);

export interface CrewSetup {
	// It is being worked on, or something in it runs or went wrong.
	isUnsettled: boolean;
	isBusy: boolean;
}

// null: any other session, or nothing set up here.
export const useCrewSetup = (session: ApiSession): CrewSetup | null => {
	const { isSmall } = useOsActions();
	const { run, side } = usePane();
	const isDictating = useIsDictatingHere();
	const job = useSetupJob(session);
	const isBusy = isJobBusy(job, session);
	const worktrees = useCrew<CrewWorktree[]>(
		job?.machine ?? LOCAL_MACHINE,
		job ? { type: 'ls_worktrees' } : null,
		{ pollMs: isBusy ? POLL_MS : REST_POLL_MS },
	);
	const isUnsettled = job !== null && (isBusy || isJobUnsettled(worktrees.data ?? [], job));
	const isOver = session.kind === 'setup' && !job?.isCurrent;

	useEffect(() => {
		if (isOver) {
			hasShown = false;
		}
	}, [isOver]);

	useEffect(() => {
		if (isBusy && !hasShown && side === null && !isSmall && !isDictating) {
			hasShown = true;
			run(CHECKS_ACTION);
		}
	}, [isBusy, side, isSmall, isDictating]);

	return job && (isUnsettled || side === TOOL.setupChecks) ? { isUnsettled, isBusy } : null;
};
