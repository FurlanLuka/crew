import type { ActionSpec, Args, PaneResult } from '../../shared/os-protocol.js';

export const MAX_PANES = 3;
export const MAX_ORBIT = 10;

export interface Pane {
	id: string;
	tool: string;
	args: Args;
	/** Changes on every load: clicks and confirmations name the result they were made on */
	resultId: string;
	result: PaneResult;
	stale: boolean;
	/** Per-field problems from this pane's last save (an invalid mutation); gone once the pane reloads */
	errors?: Record<string, string>;
}

/** A view result as it came back from the browser, before it has a pane id */
export type LoadedView = Pick<Pane, 'tool' | 'args' | 'resultId' | 'result'>;

export interface Group {
	id: string;
	/** Same tool and arguments means the same view: asking for it again focuses this group */
	key: string;
	panes: Pane[];
}

export interface Pending {
	id: string;
	paneId: string | null;
	resultId: string | null;
	action: ActionSpec;
	args: Args;
	turnId: string | null;
}

/** groups[0] is the centre; the rest orbit, newest first. */
export interface WorkspaceState {
	groups: Group[];
	active: string | null;
	pending: Pending | null;
}

export const EMPTY_WORKSPACE: WorkspaceState = { groups: [], active: null, pending: null };
