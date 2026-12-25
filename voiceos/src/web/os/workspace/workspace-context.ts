import { createContext, useContext } from 'react';
import type { Workspace } from './create-workspace.js';

/** The workspace every pane renders and acts through; the tools' API type does not matter to the UI. */
export const WorkspaceContext = createContext<Workspace<unknown> | null>(null);

export function useWorkspaceContext(): Workspace<unknown> {
	const workspace = useContext(WorkspaceContext);

	if (!workspace) {
		throw new Error('Workspace hooks must render inside <WorkspaceProvider>');
	}

	return workspace;
}
