// The tab's workspace: made once, at module level, and used again when the tab is opened again, so
// leaving the tab and coming back never leaves a client behind holding the session's socket.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ApiOsConfig } from '../../api/schema.js';
import type { OsClient } from './client.js';
import { keepWords } from './composer.js';
import { LoadingCard } from './LoadingCard.js';
import type { Screen } from './nav.js';
import { rootsFor, TOOLS } from './tools/registry.js';
import { useOsClient } from './use-os.js';
import { noteToolRun, useTurnLog } from './use-turn-log.js';
import { createWorkspace, type Workspace } from './workspace/create-workspace.js';
import { WorkspaceProvider } from './workspace/WorkspaceProvider.js';

let made: {
	client: OsClient;
	workspace: Workspace<OsClient>;
	address: string | null;
} | null = null;

// The session its address root opens, fixed when the workspace was made: a later visit at another
// address opens that one another way (use-opening.ts).
export const addressRootRef = (): string | null => made?.address ?? null;

const madeFor = (client: OsClient): Workspace<OsClient> | null =>
	made?.client === client ? made.workspace : null;

// The roots are fixed when it is made: where it first starts adds the address's. A later visit finds
// the session as it left it, so it never needs another. Made in an effect, never while rendering.
const useWorkspaceFor = (client: OsClient, start: Screen): Workspace<OsClient> | null => {
	const [workspace, setWorkspace] = useState(() => madeFor(client));
	const startAt = useRef(start);

	useEffect(() => {
		const kept = madeFor(client);

		if (kept) {
			setWorkspace(kept);

			return;
		}

		const opening = startAt.current;
		const created = createWorkspace({
			tools: TOOLS,
			roots: rootsFor(opening),
			api: client,
			onToolRun: noteToolRun,
			onUnsent: ({ args, text }) => {
				if (typeof args.ref === 'string') {
					keepWords(args.ref, text);
				}
			},
		});

		made = {
			client,
			workspace: created,
			address: opening.kind === 'session' ? opening.ref : null,
		};
		void created.client.start();
		setWorkspace(created);
	}, [client]);

	return workspace;
};

const TurnLog = () => {
	useTurnLog();

	return null;
};

interface OsWorkspaceProps {
	config: ApiOsConfig;
	// Where a fresh workspace opens: the address, else Home.
	start: Screen;
	children: ReactNode;
}

export const OsWorkspace = ({ config, start, children }: OsWorkspaceProps) => {
	const client = useOsClient();
	const workspace = useWorkspaceFor(client, start);

	useEffect(() => {
		if (!workspace) {
			return;
		}

		// Tests and demos: a request in words, as voice sends it, without a microphone. Only when the
		// server runs with VOICEOS_DEBUG_SPEECH=1, as window.voiceosOs.say.
		if (config.canSimulate) {
			Object.assign(window, {
				voiceosOs: { say: (text: string) => workspace.client.say(text) },
			});
		}

		// News goes to the tab looked at last: coming back to this one says so.
		const onVisible = () => {
			const isVisible = document.visibilityState === 'visible';

			workspace.client.setLookedAt(isVisible);

			if (isVisible) {
				workspace.client.seen();
			}
		};
		// A page beside another app, or restored whole, comes back with no change of visibility.
		const onBack = () => workspace.client.setLookedAt(true);

		document.addEventListener('visibilitychange', onVisible);
		window.addEventListener('focus', onBack);
		window.addEventListener('pageshow', onBack);

		// Leaving the tab turns voice off; the session stays on the server for the next visit.
		return () => {
			document.removeEventListener('visibilitychange', onVisible);
			window.removeEventListener('focus', onBack);
			window.removeEventListener('pageshow', onBack);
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
			<TurnLog />
			{children}
		</WorkspaceProvider>
	);
};
