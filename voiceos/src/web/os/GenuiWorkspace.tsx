// The tab's generative-ui workspace: made once per session server and key, at module level, and used
// again when the tab is opened again, so leaving the tab and coming back never leaves a client behind
// holding the session's socket. It tells Voice OS the session's id, which its news is posted for.
import { createWorkspace, type Workspace } from '@furlanluka/gen-ui-react/create-workspace';
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { WorkspaceProvider } from '@furlanluka/gen-ui-react/WorkspaceProvider';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ApiGenuiConfig } from '../../api/schema.js';
import type { OsClient } from './client.js';
import { retryDelay } from './connection.js';
import type { Screen } from './nav.js';
import { rootsFor, TOOLS } from './tools/registry.js';
import { useConnectionStatus, useOsClient } from './use-os.js';

// One workspace per browser for this tab: the session server keeps it across reloads.
const STORAGE_KEY = 'voiceos.os.genui';

let made: {
	key: string;
	client: OsClient;
	workspace: Workspace<OsClient>;
	address: string | null;
} | null = null;

// The session its address root opens, fixed when the workspace was made: a later visit at another
// address opens that one another way (OsTab).
export const addressRootRef = (): string | null => made?.address ?? null;

// The roots are fixed when it is made: where it first starts adds the address's. A later visit finds
// the session as it left it, so it never needs another.
const workspaceFor = (
	config: ApiGenuiConfig,
	client: OsClient,
	start: Screen,
): Workspace<OsClient> => {
	const key = `${config.url} ${config.token}`;

	if (made?.key === key && made.client === client) {
		return made.workspace;
	}

	made?.workspace.client.setVoice(false);

	const workspace = createWorkspace({
		tools: TOOLS,
		roots: rootsFor(start),
		api: client,
		sessionUrl: config.url,
		token: config.token,
		storageKey: STORAGE_KEY,
	});

	made = { key, client, workspace, address: start.kind === 'session' ? start.ref : null };
	void workspace.client.start();

	return workspace;
};

// Voice OS posts news for the tab's session: it is told the id whenever it changes, and again when
// crew's stream comes back (crew's server may have restarted and forgotten it). Only a post it took
// counts as told; one refused or lost is tried again, a little later each time.
const SessionIdPost = () => {
	const genui = useSessionClient();
	const { connection } = useWorkspace();
	const osClient = useOsClient();
	const crewStatus = useConnectionStatus();
	// Read while rendering: the id changes with the connection, and the effect follows it.
	const sessionId = connection === 'open' ? genui.sessionId : null;
	const told = useRef<string | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (crewStatus !== 'open') {
			told.current = null;
		}
	}, [crewStatus]);

	useEffect(() => {
		if (crewStatus !== 'open' || !sessionId || sessionId === told.current) {
			return;
		}

		let isAlive = true;
		let timer: ReturnType<typeof setTimeout> | undefined;

		void osClient.act('POST', '/genui/session', { sessionId }).then((result) => {
			if (!isAlive) {
				return;
			}

			if (result.ok) {
				told.current = sessionId;
				setAttempt(0);
			} else {
				timer = setTimeout(() => setAttempt((count) => count + 1), retryDelay(attempt));
			}
		});

		return () => {
			isAlive = false;
			clearTimeout(timer);
		};
	}, [crewStatus, sessionId, osClient, attempt]);

	return null;
};

interface GenuiWorkspaceProps {
	config: ApiGenuiConfig;
	// Where a fresh workspace opens: the address, else the oldest thing that needs you.
	start: Screen;
	children: ReactNode;
}

export const GenuiWorkspace = ({ config, start, children }: GenuiWorkspaceProps) => {
	const client = useOsClient();
	const workspace = workspaceFor(config, client, start);

	useEffect(() => {
		// Tests and demos: a request in words, as voice sends it, without a microphone. Only when Voice
		// OS runs with VOICEOS_DEBUG_SPEECH=1, as window.voiceos.say.
		if (config.canSimulate) {
			Object.assign(window, {
				voiceosOs: { say: (text: string) => workspace.client.say(text) },
			});
		}

		// Leaving the tab turns voice off; the session stays on the server for the next visit.
		return () => {
			workspace.client.setVoice(false);
			Reflect.deleteProperty(window, 'voiceosOs');
		};
	}, [workspace, config.canSimulate]);

	return (
		<WorkspaceProvider workspace={workspace}>
			<SessionIdPost />
			{children}
		</WorkspaceProvider>
	);
};
