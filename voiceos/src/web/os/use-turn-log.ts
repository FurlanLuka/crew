// Sends each finished voice turn to crew's log (turn-log.ts decides what a turn is and what it holds).
// It follows the session client directly, frame by frame, so no turn is lost to a batched render, and
// the tools gen-ui ran through the tools logger GenuiWorkspace hands it. A record that cannot be posted
// is dropped: a log line is never worth a queue.
import type { LogRecord } from '@furlanluka/gen-ui-log/fields';
import type { ClientSnapshot } from '@furlanluka/gen-ui-react/session-client';
import { useSessionClient } from '@furlanluka/gen-ui-react/use-workspace';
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

// gen-ui's tools logger says these once per tool the session server ran.
const TOOL_MESSAGES = new Set(['View loaded', 'Mutation ran', 'Tool failed']);

const toolListeners = new Set<(tool: string) => void>();

// The tools logger's records, as GenuiWorkspace's logger sees them.
export const noteToolRecord = (record: LogRecord): void => {
	const { tool } = record.fields;

	if (!TOOL_MESSAGES.has(record.message) || typeof tool !== 'string') {
		return;
	}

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
