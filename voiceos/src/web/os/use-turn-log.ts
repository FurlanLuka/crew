// Sends each finished voice turn to crew's log (turn-log.ts decides what a turn is and what it holds).
// It follows the session client directly, frame by frame, so no turn is lost to a batched render, and
// the tools that ran through the callback OsWorkspace hands the workspace. A record that cannot be posted
// is dropped: a log line is never worth a queue.
import type { ClientSnapshot } from './workspace/session-client.js';
import { useSessionClient } from './workspace/use-workspace.js';
import { useEffect } from 'react';
import {
	EMPTY_TURN_LOG,
	type TurnRecord,
	type TurnScreen,
	foldQuiet,
	foldScreen,
	foldTool,
	foldTurn,
} from './turn-log.js';
import { useOsClient } from './use-os.js';

const toolListeners = new Set<(tool: string) => void>();

export const noteToolRun = (tool: string): void => {
	for (const listener of toolListeners) {
		listener(tool);
	}
};

export const screenOf = (view: ClientSnapshot['view']): TurnScreen => {
	const pane = view?.groups.flatMap((group) => group.panes).find((each) => each.id === view.active);

	return { pane: pane?.tool ?? null, isDictating: Boolean(view?.capture) };
};

const isSameScreen = (one: TurnScreen, other: TurnScreen): boolean =>
	one.pane === other.pane && one.isDictating === other.isDictating;

const QUIET_CHECK_MS = 1000;

export const TURN_LOG_PATH = '/log/turn';

export const useTurnLog = (): void => {
	const client = useSessionClient();
	const osClient = useOsClient();

	useEffect(() => {
		let state = EMPTY_TURN_LOG;
		let snapshot = client.getSnapshot();
		let screen = screenOf(snapshot.view);

		const post = (records: TurnRecord[]) => {
			for (const record of records) {
				void osClient.act('POST', TURN_LOG_PATH, record);
			}
		};

		const unsubscribe = client.subscribe(() => {
			const next = client.getSnapshot();
			const nextScreen = screenOf(next.view);

			if (next.turn !== snapshot.turn) {
				const step = foldTurn(state, next.turn, nextScreen, Date.now());

				state = step.state;
				post(step.done);
			} else if (!isSameScreen(screen, nextScreen)) {
				state = foldScreen(state, nextScreen);
			}

			snapshot = next;
			screen = nextScreen;
		});

		const onTool = (tool: string) => {
			state = foldTool(state, tool, Date.now());
		};

		toolListeners.add(onTool);

		const timer = setInterval(() => {
			const step = foldQuiet(state, Date.now());

			state = step.state;
			post(step.done);
		}, QUIET_CHECK_MS);

		return () => {
			unsubscribe();
			toolListeners.delete(onTool);
			clearInterval(timer);
		};
	}, [client, osClient]);
};
