import type { Args, ViewPane } from '../../../shared/os-protocol.js';
import { type ComponentType, useCallback, useInsertionEffect, useRef } from 'react';
import type { ToolViewProps } from './define-tool.js';
import { useWorkspace } from './use-workspace.js';
import { useWorkspaceContext } from './workspace-context.js';

const NO_ERRORS: Record<string, string> = {};

type PaneProps = ToolViewProps<unknown, Record<string, unknown>>;

export type PaneContent =
	/** The server knows a tool this page doesn't (an older build) */
	| { status: 'unknown_tool' }
	/** Its data has not arrived yet */
	| { status: 'loading' }
	| { status: 'ready'; Component: ComponentType<PaneProps>; props: PaneProps };

interface UsePaneOptions {
	/** False for a pane shown but not in play (in orbit): its actions do nothing */
	live?: boolean;
}

/**
 * A pane's tool component and the props it takes, for a layout of your own. `run` and `report` keep their
 * identity and always act on the pane's current result, so a subscription that outlives a reload stays right.
 */
export function usePane(pane: ViewPane, { live = true }: UsePaneOptions = {}): PaneContent {
	const { client, runtime } = useWorkspaceContext();
	// Re-renders when data arrives or the component reports its own
	useWorkspace();
	const latest = useRef({ pane, live });
	// Insertion effects run before every layout and passive effect in the tree, the tool component's
	// included: whenever it reports or runs, the callbacks below act on the pane as committed
	useInsertionEffect(() => {
		latest.current = { pane, live };
	});
	const run = useCallback(
		(actionId: string, args?: Args): void => {
			const now = latest.current;

			if (now.live) {
				client.runAction(now.pane.id, now.pane.resultId, actionId, args);
			}
		},
		[client],
	);
	const report = useCallback(
		(data: unknown): void => {
			const now = latest.current;
			client.report(now.pane.id, now.pane.resultId, data);
		},
		[client],
	);
	const tool = runtime.viewTool(pane.tool);

	if (!tool) {
		return { status: 'unknown_tool' };
	}

	const cached = runtime.cached(pane.resultId);

	if (!cached) {
		return { status: 'loading' };
	}

	return {
		status: 'ready',
		Component: tool.component,
		props: {
			data: cached.data,
			fields: cached.fields as Record<string, unknown>,
			run,
			report,
			errors: pane.errors ?? NO_ERRORS,
		},
	};
}
