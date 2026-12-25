import type { ReactNode } from 'react';
import type { Workspace } from './create-workspace.js';
import { WorkspaceContext } from './workspace-context.js';

interface WorkspaceProviderProps<Api> {
	/** What `createWorkspace` returned */
	workspace: Workspace<Api>;
	children: ReactNode;
}

/** What every pane needs to render and act: read the screen with `useWorkspace`, draw panes with `usePane`. */
export function WorkspaceProvider<Api>({ workspace, children }: WorkspaceProviderProps<Api>) {
	return (
		<WorkspaceContext.Provider value={workspace as Workspace<unknown>}>
			{children}
		</WorkspaceContext.Provider>
	);
}
