import type { ActionSpec, Args, Placement } from '../../shared/os-protocol.js';
import {
	type Group,
	type LoadedView,
	MAX_ORBIT,
	MAX_PANES,
	type Pane,
	type Pending,
	type WorkspaceState,
} from './state.js';

export const centreOf = (state: WorkspaceState): Pane[] => state.groups[0]?.panes ?? [];

/** The panes in the centre, the active one first. */
export const activeFirst = (state: WorkspaceState): Pane[] => {
	const centre = centreOf(state);
	const isActive = (pane: Pane): boolean => pane.id === state.active;

	return [...centre.filter(isActive), ...centre.filter((p) => !isActive(p))];
};

export const findPane = (state: WorkspaceState, paneId: string): Pane | undefined =>
	state.groups.flatMap((g) => g.panes).find((p) => p.id === paneId);

export const isInCentre = (state: WorkspaceState, paneId: string): boolean =>
	centreOf(state).some((p) => p.id === paneId);

/**
 * Whether the pane still offers this action as it was picked: same id, tool and bound arguments. A pane that
 * reports its own data keeps its result id while its actions change, so the result id alone no longer says.
 */
export const stillOffers = (pane: Pane, action: ActionSpec): boolean =>
	pane.result.actions.some(
		(offered) =>
			offered.id === action.id &&
			offered.tool === action.tool &&
			JSON.stringify(offered.args) === JSON.stringify(action.args),
	);

/** Fields that move within a view rather than make a different one: page 2 of the admins is still the admins. */
const PAGING = new Set(['page', 'cursor']);

/** Stable across key order, so the same view asked for twice gets the same key. */
export const groupKeyOf = (tool: string, args: Args): string => {
	const filled = Object.entries(args)
		.filter(([k, v]) => !PAGING.has(k) && v !== null && v !== undefined && v !== '')
		.sort(([a], [b]) => a.localeCompare(b));

	return `${tool}:${JSON.stringify(filled)}`;
};

export const resultIdsOf = (state: WorkspaceState): string[] =>
	state.groups.flatMap((g) => g.panes.map((p) => p.resultId));

type OpenHow = 'new' | 'focus' | 'here';

interface OpenGroupParams {
	groupId: string;
	key: string;
	pane: Pane;
}

/** A new group goes to the centre; the old centre moves into orbit and the eleventh group drops off. */
export const openGroup = (
	state: WorkspaceState,
	{ groupId, key, pane }: OpenGroupParams,
): { state: WorkspaceState; how: OpenHow } => {
	const at = state.groups.findIndex((g) => g.key === key);

	if (at === 0) {
		return { state, how: 'here' };
	}

	if (at > 0) {
		return { state: focusGroup(state, state.groups[at]?.id ?? ''), how: 'focus' };
	}

	const group: Group = { id: groupId, key, panes: [pane] };
	const groups = [group, ...state.groups].slice(0, MAX_ORBIT + 1);

	return { state: { ...state, groups, active: pane.id }, how: 'new' };
};

interface OpenBesideParams {
	pane: Pane;
	slotOf: (tool: string) => string;
}

/** One side pane per slot: a second user replaces the first; past three panes the oldest side pane goes. */
export const openBeside = (
	state: WorkspaceState,
	{ pane, slotOf }: OpenBesideParams,
): WorkspaceState => {
	const [centre, ...orbit] = state.groups;

	if (!centre) {
		return state;
	}

	const slot = slotOf(pane.tool);
	const same = centre.panes.findIndex((p, i) => i > 0 && slotOf(p.tool) === slot);
	const panes = [...centre.panes];

	if (same >= 0) {
		panes[same] = pane;
	} else {
		panes.push(pane);
	}

	while (panes.length > MAX_PANES) {
		panes.splice(1, 1);
	}

	return { ...state, groups: [{ ...centre, panes }, ...orbit], active: pane.id };
};

/** A replaced main pane re-keys its group: filtered to "disabled admins", it is no longer "the admins". */
export const replacePane = (state: WorkspaceState, paneId: string, pane: Pane): WorkspaceState => ({
	...state,
	groups: state.groups.map((g) => ({
		...g,
		key: g.panes[0]?.id === paneId ? groupKeyOf(pane.tool, pane.args) : g.key,
		panes: g.panes.map((p) => (p.id === paneId ? pane : p)),
	})),
	// The pane just acted on is where attention is: "next page" makes the table active
	active: isInCentre(state, paneId) ? pane.id : state.active,
});

/** A reload (a new result) drops the last save's field errors: they were about the old one. */
const patched = (pane: Pane, patch: Partial<Omit<Pane, 'id'>>): Pane => {
	const next = { ...pane, ...patch };

	if (patch.resultId === undefined || patch.resultId === pane.resultId || 'errors' in patch) {
		return next;
	}

	const { errors: _dropped, ...rest } = next;

	return rest;
};

export const updatePane = (
	state: WorkspaceState,
	paneId: string,
	patch: Partial<Omit<Pane, 'id'>>,
): WorkspaceState => ({
	...state,
	groups: state.groups.map((g) => ({
		...g,
		panes: g.panes.map((p) => (p.id === paneId ? patched(p, patch) : p)),
	})),
});

/** The field errors a pane's save came back with; null clears them. Same state when nothing changes. */
export const setPaneErrors = (
	state: WorkspaceState,
	paneId: string,
	errors: Record<string, string> | null,
): WorkspaceState => {
	const pane = findPane(state, paneId);

	if (!pane || (!errors && !pane.errors)) {
		return state;
	}

	return {
		...state,
		groups: state.groups.map((g) => ({
			...g,
			panes: g.panes.map((p) => {
				if (p.id !== paneId) {
					return p;
				}

				const { errors: _old, ...rest } = p;

				return errors ? { ...rest, errors } : rest;
			}),
		})),
	};
};

/** Closing a group's main pane closes the group: the side panes came from it. */
export const closePane = (state: WorkspaceState, paneId: string): WorkspaceState => {
	const [centre, ...orbit] = state.groups;

	if (!centre?.panes.some((p) => p.id === paneId)) {
		return state;
	}

	const groups =
		centre.panes[0]?.id === paneId
			? orbit
			: [{ ...centre, panes: centre.panes.filter((p) => p.id !== paneId) }, ...orbit];
	const next = { ...state, groups };

	return { ...next, active: centreOf(next).at(-1)?.id ?? null };
};

export const focusGroup = (state: WorkspaceState, groupId: string): WorkspaceState => {
	const group = state.groups.find((g) => g.id === groupId);

	if (!group) {
		return state;
	}

	return {
		...state,
		groups: [group, ...state.groups.filter((g) => g !== group)],
		active: group.panes[0]?.id ?? null,
	};
};

export const setActive = (state: WorkspaceState, paneId: string): WorkspaceState =>
	isInCentre(state, paneId) ? { ...state, active: paneId } : state;

interface PlaceParams {
	placement: Placement;
	sourcePaneId: string | null;
	pane: Pane;
	groupId: string;
	slotOf: (tool: string) => string;
}

/**
 * Where a view result goes: replace its source, open beside it, or start a new group. A main pane replaced by
 * a view that is already open in orbit gives way to that group: the same view is never on screen twice.
 */
export const place = (
	state: WorkspaceState,
	{ placement, sourcePaneId, pane, groupId, slotOf }: PlaceParams,
): { state: WorkspaceState; how: OpenHow | 'replace' | 'beside' } => {
	if (placement === 'replace' && sourcePaneId && isInCentre(state, sourcePaneId)) {
		const [centre, ...orbit] = state.groups;
		const key = groupKeyOf(pane.tool, pane.args);
		const open = orbit.find((g) => g.key === key);

		if (open && centre?.panes[0]?.id === sourcePaneId) {
			return { state: focusGroup({ ...state, groups: orbit }, open.id), how: 'focus' };
		}

		return { state: replacePane(state, sourcePaneId, pane), how: 'replace' };
	}

	if (placement === 'beside' && state.groups.length > 0 && sourcePaneId) {
		return { state: openBeside(state, { pane, slotOf }), how: 'beside' };
	}

	return openGroup(state, { groupId, key: groupKeyOf(pane.tool, pane.args), pane });
};

export const paneOf = (loaded: LoadedView, id: string): Pane => ({
	id,
	tool: loaded.tool,
	args: loaded.args,
	resultId: loaded.resultId,
	result: loaded.result,
	stale: false,
});

/**
 * Places a freshly loaded view. Asked for again while open, its group's main pane shows the new result instead of
 * a second copy; only a view already in the centre leaves no step to undo.
 */
export const placeView = (
	state: WorkspaceState,
	params: PlaceParams,
): { state: WorkspaceState; recordsStep: boolean } => {
	const placed = place(state, params);

	if (placed.how !== 'here' && placed.how !== 'focus') {
		return { state: placed.state, recordsStep: true };
	}

	const main = placed.state.groups[0]?.panes[0];
	const { pane } = params;
	const next = main
		? updatePane(placed.state, main.id, {
				tool: pane.tool,
				args: pane.args,
				resultId: pane.resultId,
				result: pane.result,
				stale: false,
			})
		: placed.state;

	return { state: next, recordsStep: placed.how !== 'here' };
};

/** The pane asking stays open and active, so its Yes/Cancel bar is on screen. */
export const parkConfirmation = (state: WorkspaceState, pending: Pending): WorkspaceState => ({
	...(pending.paneId ? setActive(state, pending.paneId) : state),
	pending,
});

export type BackPlan =
	| { kind: 'focus'; groupId: string }
	| { kind: 'close'; paneId: string }
	| null;

/**
 * "Go back": to the group you were in before, the newest in orbit. With nothing in orbit, back to the main pane
 * by closing the side pane you are in. Null when there is nowhere to go.
 */
export const backOf = (state: WorkspaceState): BackPlan => {
	const previous = state.groups[1];

	if (previous) {
		return { kind: 'focus', groupId: previous.id };
	}

	// Only from a side pane: on the main pane already, there is nothing behind it to return to
	const side = centreOf(state).find((p, i) => i > 0 && p.id === state.active);

	return side ? { kind: 'close', paneId: side.id } : null;
};
