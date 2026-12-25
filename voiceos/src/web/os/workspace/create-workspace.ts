import type { ActionSpec } from '../../../shared/os-protocol.js';
import type { AnyTool } from './define-tool.js';
import { SessionClient, type Unsent } from './session-client.js';
import { ToolRuntime } from './tool-runtime.js';

export interface CreateWorkspaceOptions<Api> {
	/** Every tool the server may run: views and mutations */
	tools: readonly AnyTool<Api>[];
	/** What works from an empty screen: build them with `root(...)` */
	roots: readonly ActionSpec[];
	/** What tools call: the chat API, with the browser's own sign-in */
	api: Api;
	onToolRun?: (tool: string) => void;
	onUnsent?: (unsent: Unsent) => void;
}

export interface Workspace<Api> {
	client: SessionClient<Api>;
	runtime: ToolRuntime<Api>;
}

/** The browser side of a workspace, wired: the runtime that runs tools and the client that talks to its session. */
export const createWorkspace = <Api>(options: CreateWorkspaceOptions<Api>): Workspace<Api> => {
	const runtime = new ToolRuntime(options);
	const { onUnsent } = options;

	return {
		client: new SessionClient({ runtime, ...(onUnsent ? { onUnsent } : {}) }),
		runtime,
	};
};
