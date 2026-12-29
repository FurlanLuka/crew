// The one path for voice and clicks: an action is refused as stale, asked about, or run.
import { createLogger } from '../../log.js';
import {
	type ActionSpec,
	type Args,
	CLOSE_TOOL,
	dictationOf,
	type MutationResult,
	type TurnSource,
} from '../../shared/os-protocol.js';
import { planExecute } from '../rules/decide.js';
import type { WorkspaceState } from '../rules/state.js';
import {
	centreOf,
	isInCentre,
	paneOf,
	parkConfirmation,
	placeView,
	replacePane,
	setActive,
	setPaneErrors,
} from '../rules/workspace-rules.js';
import { close } from './builtins.js';
import type { SessionCore } from './core.js';
import { piecesOf } from './dictation.js';
import { isOfferedOnScreen, openDictation } from './dictation-state.js';
import {
	codeOf,
	done,
	needsConfirmation,
	type Outcome,
	refused,
	SPOKEN,
	withPrefix,
} from './outcome.js';
import { refreshPanes } from './refresh.js';
import { droppedPrefixOf, mutationVerdictOf } from './session-rules.js';

const log = createLogger('os');

export interface ExecuteParams {
	action: ActionSpec;
	paneId: string | null;
	resultId: string | null;
	args: Args;
	turnId: string | null;
	source: TurnSource;
	/** The person already said yes to exactly this */
	isConfirmed?: boolean;
	dictated?: string | undefined;
	/** Leaves no step behind: said all day long, messages would bury what undo is for */
	isStepless?: boolean;
	/** Panes are not loaded again after it: what comes next names the results on screen now */
	keepsScreen?: boolean;
}

type RunParams = Pick<
	ExecuteParams,
	'action' | 'paneId' | 'args' | 'turnId' | 'isStepless' | 'keepsScreen'
>;

/**
 * A dictated field whose words are still to come opens for them, and its send word runs the action. Null when
 * this action opens no field on screen.
 */
const startDictation = (
	core: SessionCore,
	{ action, paneId, resultId, args, turnId, source, dictated }: ExecuteParams,
): Outcome | null => {
	const dictation = dictationOf({ ...action, args });

	if (
		!dictation ||
		!paneId ||
		!isOfferedOnScreen(core, { paneId, resultId, actionId: action.id })
	) {
		return null;
	}

	const prefix = droppedPrefixOf(core.dropPending());

	openDictation(core, {
		paneId,
		actionId: action.id,
		pieces: piecesOf(dictated ?? ''),
		...dictation,
	});
	log.info('dictation started', { paneId, actionId: action.id, source });
	core.push(turnId);

	// A click starts it quietly, with only the dropped confirmation to say
	return source === 'click' ? done(prefix.trim()) : withPrefix(prefix, done(SPOKEN.dictating));
};

const openView = async (
	core: SessionCore,
	{ action, paneId, args, turnId }: RunParams,
): Promise<Outcome> => {
	const before = core.workspace;
	const loaded = await core.loader.loadView({ tool: action.tool, args, turnId });

	if (!loaded.ok) {
		core.push(turnId);

		return refused(loaded.code, SPOKEN.notLoaded);
	}

	const placed = placeView(core.workspace, {
		placement: action.placement,
		// A root said from anywhere has no pane of its own: beside, it opens beside what is in play
		sourcePaneId:
			paneId ?? (action.placement === 'beside' ? (centreOf(core.workspace)[0]?.id ?? null) : null),
		pane: paneOf(loaded, core.newId('p')),
		groupId: core.newId('g'),
		slotOf: core.slotOf,
	});

	core.workspace = placed.state;

	if (placed.recordsStep) {
		core.record({ state: before, undo: null, irreversible: false, label: action.label });
	}

	core.push(turnId);

	return done(loaded.result.speech);
};

/** The view a finished mutation names takes its source pane's place: the form becomes the new user's profile. */
const openInPlace = async (
	core: SessionCore,
	{ open, paneId, turnId }: { open: MutationDone['open']; paneId: string; turnId: string | null },
): Promise<string | null> => {
	const loaded = open && (await core.loader.loadView({ ...open, turnId }));

	if (!loaded?.ok) {
		return null;
	}

	const pane = paneOf(loaded, core.newId('p'));

	// Not on screen any more: its group keeps its place in orbit
	if (!isInCentre(core.workspace, paneId)) {
		core.workspace = replacePane(core.workspace, paneId, pane);

		return pane.id;
	}

	core.workspace = placeView(core.workspace, {
		placement: 'replace',
		sourcePaneId: paneId,
		pane,
		// Never used: a pane replaced in the centre makes no group
		groupId: pane.id,
		slotOf: core.slotOf,
	}).state;

	// Already open in orbit, that card came forward with the fresh data instead
	return isInCentre(core.workspace, pane.id) ? pane.id : (centreOf(core.workspace)[0]?.id ?? null);
};

type MutationDone = Extract<MutationResult, { status: 'done' }>;

/** The write landed: its step is recorded, the screen refreshed around it, and its toast shown. */
const finishMutation = async (
	core: SessionCore,
	{
		action,
		paneId,
		turnId,
		result,
		before,
		isStepless,
		keepsScreen,
	}: Omit<RunParams, 'args'> & { result: MutationDone; before: WorkspaceState },
): Promise<Outcome> => {
	if (paneId) {
		core.workspace = setPaneErrors(core.workspace, paneId, null);
	}

	if (!isStepless && !result.isStepless) {
		core.record({
			state: before,
			undo: result.undo ?? null,
			irreversible: !result.undo,
			label: action.label,
		});
	}

	const replaced = paneId ? await openInPlace(core, { open: result.open, paneId, turnId }) : null;
	const others = centreOf(core.workspace)
		.map((p) => p.id)
		.filter((id) => id !== replaced);

	if (!keepsScreen && !result.keepsScreen) {
		await refreshPanes(core, { paneIds: others, turnId });
	}

	const acted = replaced ?? paneId;

	if (acted) {
		core.workspace = setActive(core.workspace, acted);
	}

	if (result.toast) {
		core.toast(result.toast, Boolean(result.undo));
	}

	core.push(turnId);
	const stale = centreOf(core.workspace)
		.filter((p) => p.stale)
		.map((p) => p.result.title);

	return done(stale.length ? SPOKEN.notRefreshed(result.speech, stale) : result.speech);
};

const runMutation = async (
	core: SessionCore,
	{ action, paneId, args, turnId, isStepless, keepsScreen }: RunParams,
): Promise<Outcome> => {
	const before = core.workspace;
	const out = await core.loader.runTool({
		tool: action.tool,
		args,
		resultId: core.newId('r'),
		turnId,
	});
	const sourceIds = paneId ? [paneId] : [];
	const verdict = mutationVerdictOf(out);

	switch (verdict.kind) {
		case 'done':
			return finishMutation(core, {
				action,
				paneId,
				turnId,
				result: verdict.result,
				before,
				isStepless,
				keepsScreen,
			});
		// The write may still land: never claim it failed, never retry, show what is true now
		case 'uncertain':
			await refreshPanes(core, { paneIds: sourceIds, turnId, recovery: true });
			core.push(turnId);

			return refused('UNKNOWN_RESULT', SPOKEN.unsureWrite);
		case 'failed':
			core.push(turnId);

			return refused(verdict.code, SPOKEN.notWorked);
		case 'wrong_kind':
			core.push(turnId);

			return refused('WRONG_KIND', SPOKEN.notWorked);
		case 'conflict':
			await refreshPanes(core, { paneIds: sourceIds, turnId });
			core.push(turnId);

			return refused('CONFLICT', verdict.speech);
		// The form that sent it shows each field's problem
		case 'invalid':
			if (paneId) {
				core.workspace = setPaneErrors(core.workspace, paneId, verdict.errors);
			}

			core.push(turnId);

			return refused('INVALID', verdict.speech);
	}
};

/** Anything with `confirm` waits for a yes, whatever its source. */
export const execute = async (core: SessionCore, params: ExecuteParams): Promise<Outcome> => {
	const { action, paneId, resultId, args, turnId, source, isStepless, keepsScreen } = params;
	const { isConfirmed = false } = params;
	const started = startDictation(core, params);

	if (started) {
		return started;
	}

	const kind = core.kindOf(action.tool);
	const plan = planExecute({
		state: core.workspace,
		action,
		paneId,
		resultId,
		args,
		confirmed: isConfirmed,
		source,
		kind,
	});

	if (plan.kind === 'stale') {
		log.info('action refused: pane changed', { turnId, paneId, actionId: action.id });
		core.push(turnId);

		return refused('STALE_ACTION', SPOKEN.staleScreen);
	}

	if (plan.kind === 'ask') {
		core.workspace = parkConfirmation(core.workspace, {
			id: core.newId('c'),
			paneId,
			resultId,
			action: plan.action,
			args,
			turnId,
		});
		log.info('confirmation pending', { turnId, actionId: action.id, paneId, source });
		core.push(turnId);

		return needsConfirmation(plan.ask);
	}

	core.dropPending();
	const prefix = droppedPrefixOf(plan.dropped);

	if (plan.dropped) {
		log.info('pending confirmation dropped', { turnId, actionId: plan.dropped.action.id });
	}

	// Used once: a second "open it" means something else
	core.announced.take(action.id);

	if (action.tool === CLOSE_TOOL) {
		return withPrefix(prefix, close(core, paneId ?? '', turnId));
	}

	if (!kind) {
		log.warn('action refused: unknown tool', { turnId, tool: action.tool });
		core.push(turnId);

		return withPrefix(prefix, refused('UNKNOWN_TOOL', SPOKEN.unavailable));
	}

	const run = kind === 'view' ? openView : runMutation;
	const outcome = await run(core, {
		action,
		paneId,
		args,
		turnId,
		isStepless,
		keepsScreen,
	});

	log.info('action executed', {
		turnId,
		actionId: action.id,
		tool: action.tool,
		source,
		status: outcome.status,
		code: codeOf(outcome),
	});

	return withPrefix(prefix, outcome);
};
