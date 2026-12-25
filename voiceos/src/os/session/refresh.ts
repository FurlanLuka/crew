// Panes run again in place, so the screen shows what is true now.
import { createLogger } from '../../log.js';
import type { Pane } from '../rules/state.js';
import { centreOf, findPane, updatePane } from '../rules/workspace-rules.js';
import type { SessionCore } from './core.js';

const log = createLogger('os');

const RERUN_BATCH = 4;

interface RefreshPanesParams {
	paneIds: string[];
	turnId: string | null;
	/** A fresh time budget (see PaneLoader): the turn may have spent its own on a write that timed out */
	recovery?: boolean;
}

/** A confirmation is for the result it was asked on: once that pane reloads, the yes no longer applies. */
const dropStalePending = (core: SessionCore): void => {
	const { pending } = core.workspace;

	if (pending?.paneId && findPane(core.workspace, pending.paneId)?.resultId !== pending.resultId) {
		log.info('pending confirmation dropped: pane reloaded', { paneId: pending.paneId });
		core.dropPending();
	}
};

export const refreshPanes = async (
	core: SessionCore,
	{ paneIds, turnId, recovery = false }: RefreshPanesParams,
): Promise<void> => {
	const panes = paneIds
		.map((id) => findPane(core.workspace, id))
		.filter((p): p is Pane => Boolean(p));
	const refreshes = await core.loader.refresh({ panes, turnId, recovery });

	for (const { paneId, patch } of refreshes) {
		core.workspace = updatePane(core.workspace, paneId, patch);
	}

	dropStalePending(core);
};

export const refreshCentre = (
	core: SessionCore,
	turnId: string | null,
	recovery = false,
): Promise<void> =>
	refreshPanes(core, { paneIds: centreOf(core.workspace).map((p) => p.id), turnId, recovery });

/** Reloads every pane, centre first, a few at a time, so orbit groups have data too. */
export const rerunAll = async (core: SessionCore, turnId: string | null): Promise<void> => {
	const ids = core.workspace.groups.flatMap((g) => g.panes.map((p) => p.id));

	for (let i = 0; i < ids.length; i += RERUN_BATCH) {
		await refreshPanes(core, { paneIds: ids.slice(i, i + RERUN_BATCH), turnId });
		core.push(turnId);
	}
};
