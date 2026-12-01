// Voice OS's top bar, docked: the crew mark (crew's Home), Voice OS's Home with its count, one tab per
// active session, "New" for every way in; on the right Discord, Claude
// usage, "voice" (off and on) and the settings gear, a labelled tab while Settings is open. The tabs
// are the active set in its order: drag one, or Alt+← →, to move it.
import { type KeyboardEvent, useCallback, useState } from 'react';
import { listActiveRefs } from '../../shared/active.js';
import { baseRef, machineOf } from '../../shared/machine-ref.js';
import { hasMachines, isNamed, readMachineName } from '../../shared/machines.js';
import type { State } from '../../shared/protocol.js';
import { describeSessionBadge, readRefTitle } from '../derive.js';
import type { Dispatch } from '../types.js';
import { readTabParts } from '../workstream.js';
import { readMode } from '../../shared/modes.js';
import { type Spot, useMenuPress } from '../use-menu-press.js';
import { type BarItem, readItemKey, readKeyMove } from './bar-moves.js';
import { SkipBadge } from './ModeChip.js';
import { NewMenu } from './NewMenu.js';
import { TabMenu } from './TabMenu.js';
import { type BarDragProps, useBarDrag } from './use-bar-drag.js';
import { VoiceToggle } from './VoiceToggle.js';
import { GearIcon } from './GearIcon.js';

interface TopBarProps {
	state: State;
	dispatch: Dispatch;
	onHome: () => void;
	onNewSession: () => void;
}

interface BarMenuState {
	ref: string;
	spot: Spot;
}

// What the bar draws: one tab per active session, in the active order.
export const readShownItems = (state: State): BarItem[] =>
	listActiveRefs(state).map((ref) => ({ kind: 'session', ref }));

interface SessionTabProps {
	state: State;
	sessionRef: string;
	className: string;
	drag: BarDragProps;
	onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
	onOpen: () => void;
	onMenu: (spot: Spot) => void;
}

const SessionTab = ({
	state,
	sessionRef,
	className,
	drag,
	onKeyDown,
	onOpen,
	onMenu,
}: SessionTabProps) => {
	const press = useMenuPress(onMenu);
	const session = state.sessions[sessionRef];

	if (!session) {
		return null;
	}

	const badge = describeSessionBadge(session, state.asks);
	// A name is chosen to stand alone: no machine beside it.
	const machine =
		machineOf(sessionRef) && !isNamed(state, sessionRef)
			? readMachineName(state, sessionRef)
			: null;
	const { view } = state;
	const tab = readTabParts(state, sessionRef);

	return (
		<button
			type="button"
			className={`vo-tab tab ${badge.isAlarm ? 'alarm' : ''} ${className}`}
			data-ref={sessionRef}
			aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
			{...drag}
			{...press}
			onKeyDown={onKeyDown}
			// A task's screen is its workstream's tab too.
			aria-current={view.kind === 'session' && baseRef(view.ref) === sessionRef}
			title={readRefTitle(state, sessionRef) ?? `${badge.label}`}
			onClick={onOpen}
		>
			<span className={`dot ${badge.dot}`} />
			{tab.name}
			{tab.project && <span className="vo-tab-proj">{tab.project}</span>}
			{machine && <small>{machine}</small>}
			{readMode(state, sessionRef) === 'skip' && <SkipBadge />}
		</button>
	);
};

export const TopBar = ({ state, dispatch, onHome, onNewSession }: TopBarProps) => {
	const { view } = state;
	const { sevenDay, fiveHour } = state.limits;
	const discord = state.discord?.isOwnerIn ? state.discord : null;
	const usage = [sevenDay, fiveHour].filter((value) => value !== null).map((value) => `${value}%`);
	// With other machines, the usage shown is this Mac's own Claude login.
	const usageOwner = hasMachines(state) ? 'This Mac’s ' : '';
	const activeCount = listActiveRefs(state).length;
	const items = readShownItems(state);
	const [menu, setMenu] = useState<BarMenuState | null>(null);
	const closeMenu = useCallback(() => setMenu(null), []);

	const drag = useBarDrag({ items, dispatch });

	const handleKey = (event: KeyboardEvent<HTMLButtonElement>, item: BarItem) => {
		if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) {
			return;
		}

		// Alt+← is the browser's Back elsewhere: here it moves the tab, and nothing else.
		event.preventDefault();
		const move = readKeyMove(items, readItemKey(item), event.key === 'ArrowLeft' ? -1 : 1);

		if (!move) {
			return;
		}

		dispatch({ type: 'move_active', ref: item.ref, before: move.before });
	};

	const renderTab = (item: BarItem) => (
		<SessionTab
			key={item.ref}
			state={state}
			sessionRef={item.ref}
			className={drag.classFor(item)}
			drag={drag.propsFor(item)}
			onKeyDown={(event) => handleKey(event, item)}
			onOpen={() => dispatch({ type: 'switch_view', view: { kind: 'session', ref: item.ref } })}
			onMenu={(spot) => setMenu({ ref: item.ref, spot })}
		/>
	);

	const isSettings = view.kind === 'settings';

	return (
		<header className="vo-top">
			<button type="button" className="vo-brand" title="Home" onClick={onHome}>
				crew <span>voice os</span>
			</button>
			<nav className="vo-tabs" aria-label="Active sessions" onDragLeave={drag.onNavDragLeave}>
				<button
					type="button"
					className="vo-tab"
					aria-current={view.kind === 'active'}
					onClick={() => dispatch({ type: 'switch_view', view: { kind: 'active' } })}
				>
					<b>Home</b>
					{activeCount > 0 && <span className="vo-count">{activeCount}</span>}
				</button>
				<span className="vo-sep" />
				{items.map(renderTab)}
				<NewMenu state={state} dispatch={dispatch} onNewSession={onNewSession} />
			</nav>
			{menu && state.sessions[menu.ref] && (
				<TabMenu
					state={state}
					dispatch={dispatch}
					sessionRef={menu.ref}
					spot={menu.spot}
					onClose={closeMenu}
				/>
			)}
			<div className="vo-right">
				{discord && (
					<span
						className="vo-discord"
						title={
							discord.isHearing
								? 'You are in the Discord voice channel: Voice OS hears and speaks there; this page shows and types.'
								: 'You are in the Discord voice channel, but Voice OS is not hearing you: pick a mode to try again.'
						}
					>
						<span className={`dot ${discord.isHearing ? 'ok' : 'ask'}`} />
						Voice via Discord · {discord.channelName}
						{discord.isHearing ? '' : ' · not hearing'}
					</span>
				)}
				{usage.length > 0 && (
					<span className="vo-usage" title={`${usageOwner}Claude usage: this week, 5-hour window`}>
						{usage.join(' · ')}
					</span>
				)}
				<VoiceToggle isOff={state.voiceOff} dispatch={dispatch} />
				{/* A quiet icon until Settings is open; then a labelled tab, like the page it is on. */}
				<button
					type="button"
					className={isSettings ? 'vo-tab vo-settings' : 'vo-gear'}
					aria-label="Voice OS settings"
					title="Voice OS settings"
					aria-current={isSettings}
					onClick={() => dispatch({ type: 'switch_view', view: { kind: 'settings' } })}
				>
					<GearIcon />
					{isSettings && <b>Settings</b>}
				</button>
			</div>
		</header>
	);
};
