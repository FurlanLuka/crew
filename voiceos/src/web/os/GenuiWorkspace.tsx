// The tab's generative-ui workspace: made once per session server and key, at module level, and used
// again when the tab is opened again, so leaving the tab and coming back never leaves a client behind
// holding the session's socket. A new key or server reloads the page: generative-ui's client has no
// way to let its socket go. It tells Voice OS the session's id, which its news is posted for.
import { createBrowserLogger } from '@furlanluka/gen-ui-log/browser';
import type { LogRecord } from '@furlanluka/gen-ui-log/fields';
import { createWorkspace, type Workspace } from '@furlanluka/gen-ui-react/create-workspace';
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { WorkspaceProvider } from '@furlanluka/gen-ui-react/WorkspaceProvider';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ApiGenuiConfig } from '../../api/schema.js';
import type { OsClient } from './client.js';
import { LoadingCard } from './LoadingCard.js';
import { retryDelay } from './connection.js';
import type { Screen } from './nav.js';
import { rootsFor, TOOLS } from './tools/registry.js';
import { useStreamStatus, useOsClient } from './use-os.js';
import { noteToolRecord, useTurnLog } from './use-turn-log.js';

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

const keyOf = (config: ApiGenuiConfig): string => `${config.url} ${config.token}`;

const madeFor = (key: string, client: OsClient): Workspace<OsClient> | null =>
	made?.key === key && made.client === client ? made.workspace : null;

// The roots are fixed when it is made: where it first starts adds the address's. A later visit finds
// the session as it left it, so it never needs another. Made in an effect, never while rendering.
const useWorkspaceFor = (
	config: ApiGenuiConfig,
	client: OsClient,
	start: Screen,
): Workspace<OsClient> | null => {
	const key = keyOf(config);
	const [workspace, setWorkspace] = useState(() => madeFor(key, client));
	const startAt = useRef(start);

	useEffect(() => {
		const kept = madeFor(key, client);

		if (kept) {
			setWorkspace(kept);

			return;
		}

		// Another key or server than the one connected: the old client would keep its socket.
		if (made) {
			made.workspace.client.setVoice(false);
			location.reload();

			return;
		}

		const opening = startAt.current;
		// gen-ui's own tools logger, as it makes it (its records reach the session server), and each tool
		// it ran is noted for the turn log.
		let toService: ((record: LogRecord) => void) | null = null;
		const logger = createBrowserLogger({
			component: 'Tools',
			sink: (record) => {
				toService?.(record);
				noteToolRecord(record);
			},
		});
		const created = createWorkspace({
			tools: TOOLS,
			roots: rootsFor(opening),
			api: client,
			sessionUrl: config.url,
			token: config.token,
			storageKey: STORAGE_KEY,
			logger,
		});

		toService = created.client.sink;

		made = {
			key,
			client,
			workspace: created,
			address: opening.kind === 'session' ? opening.ref : null,
		};
		void created.client.start();
		setWorkspace(created);
	}, [key, client, config.url, config.token]);

	return workspace;
};

// Voice OS forgets an id not posted for two hours (SESSION_TTL_MS): a tab left open says it again
// well inside that.
const REPOST_MS = 30 * 60 * 1000;

// Voice OS posts news for the tab's session: it is told the id whenever it changes, again when
// crew's stream comes back (crew's server may have restarted and forgotten it), every half hour and
// when the tab is looked at again. Only a post it took counts as told; one refused or lost is tried
// again, a little later each time.
const SessionIdPost = () => {
	const genui = useSessionClient();
	const { connection } = useWorkspace();
	const osClient = useOsClient();
	const crewStatus = useStreamStatus();
	// Read while rendering: the id changes with the connection, and the effect follows it.
	const sessionId = connection === 'open' ? genui.sessionId : null;
	const told = useRef<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [round, setRound] = useState(0);

	useEffect(() => {
		if (crewStatus !== 'open') {
			told.current = null;
		}
	}, [crewStatus]);

	useEffect(() => {
		const tellAgain = () => {
			told.current = null;
			setRound((count) => count + 1);
		};

		const onVisible = () => {
			if (document.visibilityState === 'visible') {
				tellAgain();
			}
		};

		const timer = setInterval(tellAgain, REPOST_MS);

		document.addEventListener('visibilitychange', onVisible);

		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, []);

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
	}, [crewStatus, sessionId, osClient, attempt, round]);

	return null;
};

const TurnLog = () => {
	useTurnLog();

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
	const workspace = useWorkspaceFor(config, client, start);

	useEffect(() => {
		if (!workspace) {
			return;
		}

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

	if (!workspace) {
		return (
			<div className="os">
				<LoadingCard />
			</div>
		);
	}

	return (
		<WorkspaceProvider workspace={workspace}>
			<SessionIdPost />
			<TurnLog />
			{children}
		</WorkspaceProvider>
	);
};
