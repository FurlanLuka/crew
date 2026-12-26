// What the workspace does itself, with no tool behind it: close, go back, clear, undo.
import { EMPTY_WORKSPACE } from '../rules/state.js';
import { type HistoryEntry, planUndo } from '../rules/history.js';
import { backOf, centreOf, closePane, findPane, focusGroup } from '../rules/workspace-rules.js';
import type { SessionCore } from './core.js';
import { done, type Outcome, refused, shown, SPOKEN, withPrefix } from './outcome.js';
import { refreshCentre, rerunAll } from './refresh.js';
import { droppedPrefixOf, midSentence, undoVerdictOf } from './session-rules.js';

/** A change of layout only: undo puts the panes back, and no data with them. */
const layoutStep = (core: SessionCore, label: string): HistoryEntry => ({
	state: core.workspace,
	undo: null,
	irreversible: false,
	label,
});

export const close = (core: SessionCore, paneId: string, turnId: string | null): Outcome => {
	const pane = findPane(core.workspace, paneId);
	const next = closePane(core.workspace, paneId);

	if (next === core.workspace || !pane) {
		// The screen catches up: a confirmation this action dropped must not linger as a Yes bar
		core.push(turnId);

		return refused('NOT_OPEN', SPOKEN.notOpen);
	}

	core.record(layoutStep(core, `Close ${pane.result.title}`));
	core.workspace = next;

	// Its Yes/Cancel bar closed with its pane (or with the group's main pane)
	const { pending } = next;
	const dropped = pending?.paneId && !findPane(next, pending.paneId) ? core.dropPending() : null;

	core.push(turnId);
	const centre = centreOf(core.workspace);
	const [back] = centre;

	return withPrefix(
		droppedPrefixOf(dropped),
		done(
			back && centre.length === 1 && pane.id !== back.id
				? SPOKEN.backTo(back.result.spokenTitle)
				: SPOKEN.closed,
		),
	);
};

export const focus = (core: SessionCore, groupId: string, turnId: string | null): Outcome => {
	const next = focusGroup(core.workspace, groupId);

	if (next === core.workspace) {
		return refused('NOT_OPEN', SPOKEN.notOpen);
	}

	core.record(layoutStep(core, 'Go back'));
	core.workspace = next;
	const dropped = core.dropPending();

	core.push(turnId);
	const title = centreOf(core.workspace)[0]?.result.spokenTitle ?? 'it';
	const prefix = droppedPrefixOf(dropped);
	const outcome = withPrefix(prefix, done(SPOKEN.backTo(title)));

	// A question it left unanswered is said to be off: no screen shows that
	return prefix ? outcome : shown(outcome);
};

/** "Go back": to the previous group, or from a side pane to its main pane. */
export const back = (core: SessionCore, turnId: string | null): Outcome => {
	const plan = backOf(core.workspace);

	if (!plan) {
		const here = centreOf(core.workspace)[0]?.result.spokenTitle;

		return refused('NOTHING_TO_GO_BACK', SPOKEN.nothingBehind(here));
	}

	if (plan.kind === 'focus') {
		return focus(core, plan.groupId, turnId);
	}

	const asked = core.workspace.pending;
	const outcome = close(core, plan.paneId, turnId);

	// The same as for a group: a question it dropped is said to be off
	return core.workspace.pending === asked ? shown(outcome) : outcome;
};

/** Clears the workspace; it is one step in history, so "undo" brings everything back. */
export const closeAll = (core: SessionCore, turnId: string | null): Outcome => {
	if (!core.workspace.groups.length) {
		return refused('NOT_OPEN', SPOKEN.nothingOpen);
	}

	// Undo brings the panes back, never an unanswered "Disable Diego?"
	const dropped = core.dropPending();

	core.record(layoutStep(core, 'Close everything'));
	core.workspace = EMPTY_WORKSPACE;
	core.push(turnId);

	return withPrefix(droppedPrefixOf(dropped), done(SPOKEN.cleared));
};

/** Runs the step's data undo. Null when it worked; otherwise what to say, with the layout left as it is. */
const undoData = async (
	core: SessionCore,
	{ entry, rest, turnId }: { entry: HistoryEntry; rest: HistoryEntry[]; turnId: string | null },
): Promise<Outcome | null> => {
	if (!entry.undo) {
		return null;
	}

	const out = await core.loader.runTool({
		tool: entry.undo.tool,
		args: entry.undo.args,
		resultId: core.newId('r'),
		turnId,
	});
	const verdict = undoVerdictOf(out);

	const stopOffering = (): void => {
		core.past = [...rest, { ...entry, undo: null, irreversible: true }];
		core.steps += 1;
	};

	switch (verdict.kind) {
		case 'done':
			return null;
		// Like any write, an undo that timed out may still land: say so, show what's true, never send it twice
		case 'uncertain':
			stopOffering();
			await refreshCentre(core, turnId, true);
			core.push(turnId);

			return refused('UNKNOWN_RESULT', SPOKEN.unsureUndo);
		// A passing failure (5xx, out of time): keep the step so undo can be retried
		case 'retry':
			core.push(turnId);

			return refused('UNDO_FAILED', SPOKEN.undoRetry);
		// The API said no (it changed since): show what is true now, and stop offering an undo that keeps failing
		case 'refused':
			stopOffering();
			await refreshCentre(core, turnId);
			core.push(turnId);

			return refused('UNDO_FAILED', SPOKEN.undoRefused);
	}
};

/** Undo runs the declared data undo first; only if that worked does the layout go back. */
export const undo = async (
	core: SessionCore,
	turnId: string | null,
	expectedDepth?: number,
): Promise<Outcome> => {
	if (expectedDepth !== undefined && expectedDepth !== core.steps) {
		core.push(turnId);

		return refused('STALE_UNDO', SPOKEN.staleUndo);
	}

	const plan = planUndo(core.past);

	if (plan.status === 'refused') {
		return plan.code === 'NOTHING_TO_UNDO'
			? refused(plan.code, SPOKEN.nothingToUndo)
			: refused(plan.code, SPOKEN.irreversible(midSentence(plan.label ?? 'it')));
	}

	const { entry, rest } = plan;
	const failed = await undoData(core, { entry, rest, turnId });

	if (failed) {
		return failed;
	}

	const dropped = core.workspace.pending;

	core.workspace = { ...entry.state, pending: null };
	core.past = rest;
	core.steps += 1;
	core.push(turnId);
	// Restored panes may hold results the browser no longer has (after a reload), so reload them all
	await rerunAll(core, turnId);

	return withPrefix(droppedPrefixOf(dropped), done(SPOKEN.undone));
};
