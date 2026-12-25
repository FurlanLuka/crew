import type { ToolRef } from '../../shared/os-protocol.js';
import type { WorkspaceState } from './state.js';
import { resultIdsOf } from './workspace-rules.js';

export const MAX_HISTORY = 30;

export interface HistoryEntry {
	/** The workspace before the step */
	state: WorkspaceState;
	/** The mutation that reverses the step's data change, if any */
	undo: ToolRef | null;
	/** A data change with no declared undo: undo stops here rather than pretend */
	irreversible: boolean;
	label: string;
}

export const pushHistory = (history: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] =>
	[...history, entry].slice(-MAX_HISTORY);

export type UndoPlan =
	| { status: 'refused'; code: 'NOTHING_TO_UNDO' | 'IRREVERSIBLE'; label: string | null }
	| { status: 'undo'; entry: HistoryEntry; rest: HistoryEntry[] };

export const planUndo = (history: HistoryEntry[]): UndoPlan => {
	const entry = history.at(-1);

	if (!entry) {
		return { status: 'refused', code: 'NOTHING_TO_UNDO', label: null };
	}

	if (entry.irreversible) {
		return { status: 'refused', code: 'IRREVERSIBLE', label: entry.label };
	}

	return { status: 'undo', entry, rest: history.slice(0, -1) };
};

/** Removes panes whose tool the browser no longer has; empty groups go with them. */
const dropTools = (state: WorkspaceState, names: ReadonlySet<string>): WorkspaceState => {
	const groups = state.groups
		.map((g) => ({ ...g, panes: g.panes.filter((p) => names.has(p.tool)) }))
		.filter((g) => g.panes.length > 0);
	const ids = new Set(groups.flatMap((g) => g.panes.map((p) => p.id)));

	return {
		groups,
		active:
			state.active && ids.has(state.active) ? state.active : (groups[0]?.panes.at(-1)?.id ?? null),
		pending: state.pending?.paneId && !ids.has(state.pending.paneId) ? null : state.pending,
	};
};

interface PruneParams {
	state: WorkspaceState;
	history: HistoryEntry[];
	/** Every tool the browser has now */
	names: ReadonlySet<string>;
}

/** The workspace and its history once a new manifest dropped tools: nothing left names a tool that is gone. */
export const pruneToTools = ({
	state,
	history,
	names,
}: PruneParams): { state: WorkspaceState; history: HistoryEntry[] } => ({
	state: dropTools(state, names),
	history: history.map((h) => ({
		...h,
		state: dropTools(h.state, names),
		// An undo whose tool is gone can't run: the step becomes irreversible, it is never skipped
		...(h.undo && !names.has(h.undo.tool) ? { undo: null, irreversible: true } : {}),
	})),
});

/** Every result id the browser may be asked to show again: the live view plus what undo can restore. */
export const retainedResultIds = (state: WorkspaceState, history: HistoryEntry[]): string[] => [
	...new Set([...resultIdsOf(state), ...history.flatMap((h) => resultIdsOf(h.state))]),
];
