// One pane: its tool's card, with what it needs to act on itself, and a reload that failed said above
// what it last showed. A click right after the card reported fresh data waits until that report has
// reached the server: the session client sends reports a beat later than clicks, and a click that
// arrives first is refused there as out of date (or lands on what the card showed a moment before).
import type { ToolViewProps } from './workspace/define-tool.js';
import { usePane as useToolPane } from './workspace/use-pane.js';
import { useSessionClient } from './workspace/use-workspace.js';
import type { Args, ViewPane } from '../../shared/os-protocol.js';
import { useCallback, useEffect, useRef } from 'react';
import { LoadingCard } from './LoadingCard.js';
import { type PaneActions, PaneContext } from './os-context.js';

// The session client gathers reports for 200 ms before sending them; the rest is the way there.
export const REPORT_SETTLE_MS = 350;

// How long a click waits after the last report, pure: nothing once it has settled, nor before the
// card ever reported.
export const holdFor = (lastReportAt: number | null, now: number): number =>
	lastReportAt === null ? 0 : Math.max(0, lastReportAt + REPORT_SETTLE_MS - now);

type Props = ToolViewProps<unknown, Record<string, unknown>>;

// run and report that keep their identity, as the workspace's own do, with the hold between them.
const useHeldActions = (props: Props | null) => {
	const latest = useRef(props);
	const lastReportAt = useRef<number | null>(null);
	// Clicks waiting for a report to go, each with how to send it.
	const waiting = useRef(new Map<ReturnType<typeof setTimeout>, () => void>());

	// The last ready props: a held click still goes if the pane reloads meanwhile.
	if (props) {
		latest.current = props;
	}

	// A pane drawn again from scratch (its group parked and back, a remount) sends what it held at
	// once rather than dropping a click.
	useEffect(() => {
		const held = waiting.current;

		return () => {
			for (const [timer, send] of held) {
				clearTimeout(timer);
				send();
			}

			held.clear();
		};
	}, []);

	const report = useCallback((data: unknown) => {
		lastReportAt.current = Date.now();
		latest.current?.report(data);
	}, []);

	const run = useCallback((actionId: string, args?: Args) => {
		const send = () => latest.current?.run(actionId, args);
		const wait = holdFor(lastReportAt.current, Date.now());

		if (wait === 0) {
			send();

			return;
		}

		const timer = setTimeout(() => {
			waiting.current.delete(timer);
			send();
		}, wait);

		waiting.current.set(timer, send);
	}, []);

	return { report, run };
};

interface PaneViewProps {
	pane: ViewPane;
	isMain: boolean;
	// The pane beside this main one, if any: its button shows pressed.
	side: ViewPane | null;
}

export const PaneView = ({ pane, isMain, side }: PaneViewProps) => {
	const workspace = useSessionClient();
	const content = useToolPane(pane);
	const held = useHeldActions(content.status === 'ready' ? content.props : null);

	if (content.status !== 'ready') {
		return content.status === 'unknown_tool' ? (
			<LoadingCard text="This page is older than crew's server: reload it." isError />
		) : (
			<LoadingCard />
		);
	}

	const { Component, props } = content;
	const actions: PaneActions = {
		id: pane.id,
		tool: pane.tool,
		title: pane.title,
		subtitle: pane.subtitle,
		run: held.run,
		runNow: props.run,
		close: () => workspace.close(pane.id),
		side: side?.tool ?? null,
		sideArgs: side?.args ?? {},
		closeSide: () => {
			if (side) {
				workspace.close(side.id);
			}
		},
	};

	return (
		<PaneContext.Provider value={actions}>
			<div
				className={`os-pane ${isMain ? 'is-main' : 'is-side'}`}
				data-tool={pane.tool}
				data-stale={pane.stale || undefined}
			>
				{pane.stale && (
					<div className="os-stale" role="status">
						Couldn't refresh: this shows what it last read.
					</div>
				)}
				<Component {...props} run={held.run} report={held.report} />
			</div>
		</PaneContext.Provider>
	);
};
