// A row's running sub-agents: a quiet count on the row's right while its session has any, which
// opens their list; each opens its transcript. A sibling of the row's button, never inside it, so a
// click on it never selects the row. The list is a manual popover — the top layer, so neither the
// tasks' scroll nor a phone screen's slide clips it — anchored under the badge on a desktop and a
// sheet from the bottom on a phone (phone.css).
import { type CSSProperties, useCallback, useRef, useState } from 'react';
import type { State } from '../../../shared/protocol.js';
import { countRunningAgents, describeAgentsBadge, listAgentRows } from '../../agents.js';
import { useDismiss } from '../../use-dismiss.js';
import { fitSpot, type Spot } from '../../use-menu-press.js';
import { useNow } from '../../use-now.js';
import { AgentIcon } from '../icons.js';

const ELAPSED_TICK_MS = 1000;
// .ws-agentpop's width on a desktop.
const POPOVER_WIDTH = 300;
const GAP_PX = 4;

interface AgentsBadgeProps {
	state: State;
	sessionRef: string;
	onOpen: (ref: string, taskId: string) => void;
}

interface AgentsPopoverProps extends AgentsBadgeProps {
	spot: Spot;
	label: string;
	onClose: () => void;
}

const AgentsPopover = ({ state, sessionRef, spot, label, onOpen, onClose }: AgentsPopoverProps) => {
	const now = useNow(ELAPSED_TICK_MS);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const session = state.sessions[sessionRef];
	const rows = session ? listAgentRows(session, now) : [];

	useDismiss(true, wrapRef, onClose);

	return (
		<div
			ref={(element) => {
				wrapRef.current = element;

				if (element && !element.matches(':popover-open')) {
					element.showPopover();
					element.querySelector<HTMLButtonElement>('.ws-agent')?.focus();
				}
			}}
			popover="manual"
			role="dialog"
			aria-label={label}
			className="ws-agentpop"
			// Variables, not left/top: a phone's sheet ignores them.
			style={
				{
					'--pop-x': `${fitSpot(spot, POPOVER_WIDTH, window.innerWidth).x}px`,
					'--pop-y': `${spot.y}px`,
				} as CSSProperties
			}
		>
			<p className="ws-agentpop-cap">{label}</p>
			{rows.map((row) => (
				<button
					key={row.taskId}
					type="button"
					className="ws-agent"
					data-task={row.taskId}
					onClick={() => {
						onClose();
						onOpen(sessionRef, row.taskId);
					}}
				>
					<span className="ws-agent-top">
						<i className="dot running" />
						<b>{row.type}</b>
						<span className="el">{row.elapsed}</span>
					</span>
					<span className="ws-agent-desc">
						{row.description}
						{row.isBackground ? ' · background' : ''}
					</span>
					{row.step && <span className="ws-agent-step">▸ {row.step}</span>}
				</button>
			))}
		</div>
	);
};

export const AgentsBadge = ({ state, sessionRef, onOpen }: AgentsBadgeProps) => {
	const [spot, setSpot] = useState<Spot | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const count = countRunningAgents(state.sessions[sessionRef]);
	const label = describeAgentsBadge(count, sessionRef);
	const close = useCallback(() => setSpot(null), []);

	if (count === 0) {
		// The last one ended with the list open: the next one starts with it closed.
		if (spot) {
			setSpot(null);
		}

		return null;
	}

	const toggle = () => {
		const button = buttonRef.current;
		// Under the whole row, right-aligned with the badge: the row's own lines stay readable.
		const below = (button?.closest('.ws-rowwrap') ?? button)?.getBoundingClientRect().bottom;
		const right = button?.getBoundingClientRect().right;

		setSpot(
			spot || below === undefined || right === undefined
				? null
				: { x: right - POPOVER_WIDTH, y: below + GAP_PX },
		);
	};

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				className="ws-agents"
				aria-label={label}
				aria-expanded={spot !== null}
				// A press here is the badge's own: the open list's outside-press must not close it first.
				onPointerDown={(event) => spot && event.stopPropagation()}
				onClick={toggle}
			>
				<AgentIcon />
				<span>{count}</span>
			</button>
			{spot && (
				<AgentsPopover
					state={state}
					sessionRef={sessionRef}
					spot={spot}
					label={label}
					onOpen={onOpen}
					onClose={close}
				/>
			)}
		</>
	);
};
