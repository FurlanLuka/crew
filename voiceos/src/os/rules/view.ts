import { suggestionsOf } from './candidates.js';
import type { ActionSpec, Capture, Json, WorkspaceView } from '../../shared/os-protocol.js';
import type { WorkspaceState } from './state.js';
import { activeFirst, centreOf } from './workspace-rules.js';

interface ToViewParams {
	state: WorkspaceState;
	roots: ActionSpec[];
	canUndo: boolean;
	historyDepth: number;
	/** The dictation in progress, when there is one */
	capture?: Capture | null;
	isPaused?: boolean;
}

export const toWorkspaceView = ({
	state,
	roots,
	canUndo,
	historyDepth,
	capture = null,
	isPaused = false,
}: ToViewParams): WorkspaceView => ({
	groups: state.groups.map((g) => ({
		id: g.id,
		title: g.panes[0]?.result.title ?? '',
		panes: g.panes.map((p) => ({
			id: p.id,
			tool: p.tool,
			args: p.args,
			resultId: p.resultId,
			title: p.result.title,
			subtitle: p.result.subtitle,
			summary: p.result.summary,
			size: p.result.size,
			stale: p.stale,
			confirm: state.pending?.paneId === p.id ? (state.pending.action.confirm ?? null) : null,
			confirmDestructive:
				state.pending?.paneId === p.id && Boolean(state.pending.action.destructive),
			...(p.errors ? { errors: p.errors } : {}),
		})),
	})),
	active: state.active,
	pendingLabel: state.pending?.action.confirm ?? null,
	pendingId: state.pending?.id ?? null,
	canUndo,
	historyDepth,
	suggestions: suggestionsOf({ state, roots, canUndo }),
	capture,
	...(isPaused ? { isPaused } : {}),
});

export type ScreenPane = {
	pane: string;
	active: boolean;
	stale?: true;
	context: Json;
	/** Only on the voice's own screen (`observedScreenOf`) */
	observed?: string[];
};

/** Its JSON is the contract Jev, Haiku and Omnio read, so its shape changes only on purpose. */
export type Screen = {
	centre: ScreenPane[];
	/** Each orbit group's main pane title, newest first */
	orbit: string[];
	pendingConfirmation: string | null;
};

/** The compact screen Jev and Haiku read to resolve "this", "her", "the second one". */
export const screenOf = (state: WorkspaceState): Screen => ({
	centre: centreOf(state).map((p) => ({
		pane: p.result.title,
		active: p.id === state.active,
		...(p.stale ? { stale: true as const } : {}),
		context: p.result.context,
	})),
	orbit: state.groups.slice(1).map((g) => g.panes[0]?.result.title ?? ''),
	pendingConfirmation: state.pending?.action.confirm ?? null,
});

/**
 * The voice's screen: with what lately went on in each pane, so it can talk about it. Never given to Jev or
 * Haiku: words from a pane must not choose what runs.
 */
export const observedScreenOf = (state: WorkspaceState): Screen => {
	const screen = screenOf(state);
	const panes = centreOf(state);

	return {
		...screen,
		centre: screen.centre.map((shown, at) => {
			const observed = panes[at]?.result.observed;

			return observed?.length ? { ...shown, observed } : shown;
		}),
	};
};

/** What one pane holds as plain text: read only to answer a question about it, never to choose an action. */
export type PaneText = { pane: string; text: string };

/** The text of each pane in the centre that has some, the active one first. */
export const paneTextsOf = (state: WorkspaceState): PaneText[] =>
	activeFirst(state).flatMap((p) =>
		p.result.text?.trim() ? [{ pane: p.result.title, text: p.result.text }] : [],
	);
