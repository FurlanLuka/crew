// Voice OS on a phone: the same state, components and tokens as the desktop, arranged for a narrow
// touch screen — Home as a list of workstreams, a top bar with back, the name and ⋯ instead of the tab
// strip, a session that is only its conversation, and one bar to type or dictate. Screens slide by
// depth and go back with a swipe or the phone's back. The view is still the server's, shared with
// every tab: words typed here go to the session on screen. ⋯ is this page's alone.
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { isTaskRef } from '../../../shared/machine-ref.js';
import type { ClientMessage, State } from '../../../shared/protocol.js';
import type { Dispatch } from '../../types.js';
import type { Half } from '../../home/prefs.js';
import { IS_LARGE_SCREEN, isIosApp } from '../../phone.js';
import { readBackView, readDepth, readViewKey } from '../../phone-nav.js';
import { useIsNarrow } from '../../use-is-narrow.js';
import { usePendingView } from '../../use-phone-pending.js';
import { usePhoneHistory } from '../../use-phone-history.js';
import { usePhoneTransition } from '../../use-phone-transition.js';
import { usePhoneViewport } from '../../use-phone-viewport.js';
import { type BackResult, useSwipeBack } from '../../use-swipe-back.js';
import type { Dictation } from '../../use-dictation.js';
import type { Draft } from '../../use-drafts.js';
import { Activate } from '../Activate.js';
import { Settings } from '../Settings.js';
import { InstallGuide } from './InstallGuide.js';
import { PhoneBar } from './PhoneBar.js';
import { PhoneHome } from './PhoneHome.js';
import { PhoneSession } from './PhoneSession.js';
import { PhoneTopBar } from './PhoneTopBar.js';

interface PhoneChatProps {
	state: State;
	dispatch: Dispatch;
	send: (message: ClientMessage) => void;
	dictation: Dictation;
	box: Draft;
	// Voice OS's notices (connection, the mic, the dictation key, machines): the same on every layout.
	notices: ReactNode;
	// A phone's link opened in the browser: the install guide, until it is saved or waved away.
	isInstallShown: boolean;
	onInstallDismissed: () => void;
	onNewSession: (machine?: string) => void;
	onSetUp: (machine: string) => void;
	onPick: (half: Half) => void;
}

export const PhoneChat = ({
	state: serverState,
	dispatch: serverDispatch,
	send,
	dictation,
	box,
	notices,
	isInstallShown,
	onInstallDismissed,
	onNewSession,
	onSetUp,
	onPick,
}: PhoneChatProps) => {
	// The screen moves before the server answers; everything below sees the view the phone shows.
	const { state, dispatch } = usePendingView(serverState, serverDispatch);
	// The session ⋯ was opened on: another session on screen closes it.
	const [moreFor, setMoreFor] = useState<string | null>(null);
	const { view } = state;
	const session = view.kind === 'session' ? state.sessions[view.ref] : undefined;
	const isMoreOpen = Boolean(session && moreFor === session.ref);
	const rootRef = useRef<HTMLDivElement>(null);
	const isSwiped = useRef(false);
	const isNarrow = useIsNarrow();
	const transition = usePhoneTransition(view, isSwiped);
	const stateRef = useRef(state);
	stateRef.current = state;

	// One back for the top bar, the edge swipe and the phone's back gesture: ⋯ first, then up a level.
	const goBack = useCallback((): BackResult => {
		if (isMoreOpen) {
			setMoreFor(null);

			return 'here';
		}

		const back = readBackView(stateRef.current);

		if (back) {
			dispatch({ type: 'switch_view', view: back });
		}

		return 'sent';
	}, [isMoreOpen, dispatch]);

	// ⋯ counts as a level: the phone's back closes it like any screen.
	const level = readDepth(view) + (isMoreOpen ? 1 : 0);
	const viewKey = readViewKey(view);
	usePhoneViewport(viewKey);
	usePhoneHistory(level, goBack);
	// Only the installed iPhone app: Android's system back and a browser's own edge swipe already pop
	// the history entry, and a second back of ours would skip a level.
	const isSwipeArmed = level > 0 && isIosApp();
	useSwipeBack({
		rootRef,
		isEnabled: isSwipeArmed,
		onBack: () => {
			isSwiped.current = true;
			const result = goBack();

			// Only a screen change follows the swipe; ⋯ closing keeps this one.
			if (result === 'here') {
				isSwiped.current = false;
			}

			return result;
		},
	});
	// Under a swipe back to Home, Home itself, as an app uncovers the screen it returns to. Any other
	// screen above is uncovered as the page's own colour. Drawn whenever the swipe is armed and hidden
	// until it moves: rendering it as the finger lands would cost the gesture its first frames.
	const backView = isSwipeArmed && !isMoreOpen ? readBackView(state) : null;
	const underState = backView?.kind === 'active' ? { ...state, view: backView } : null;

	if (isInstallShown) {
		return (
			<div className="vo phone">
				<InstallGuide onDismiss={onInstallDismissed} />
			</div>
		);
	}

	return (
		<div className={`vo phone ${session && isTaskRef(session.ref) ? 'is-task' : ''}`} ref={rootRef}>
			{underState && (
				<div className="ph-under" aria-hidden="true" inert>
					<PhoneTopBar
						state={underState}
						dispatch={dispatch}
						onBack={() => 'here'}
						onNewSession={() => undefined}
						onMore={() => undefined}
						onPick={() => undefined}
					/>
					<main className="vo-main">
						<PhoneHome state={underState} dispatch={dispatch} />
					</main>
					<div className="ph-under-dim" />
				</div>
			)}
			<div key={viewKey} className={`ph-screen ${transition ?? ''}`}>
				<PhoneTopBar
					state={state}
					dispatch={dispatch}
					onBack={goBack}
					onNewSession={() => onNewSession()}
					onMore={() => setMoreFor(session?.ref ?? null)}
					onPick={onPick}
				/>
				<main className={`vo-main ${session ? 'in-session' : ''}`}>
					{notices}
					{session ? (
						<PhoneSession
							key={session.ref}
							session={session}
							state={state}
							dispatch={dispatch}
							send={send}
							isMoreOpen={isMoreOpen}
							onCloseMore={() => setMoreFor(null)}
						/>
					) : view.kind === 'activate' ? (
						<Activate
							key={view.machine ?? 'all'}
							state={state}
							dispatch={dispatch}
							{...(view.machine ? { machine: view.machine } : {})}
							onNewSession={onNewSession}
							onSetUpMachine={onSetUp}
						/>
					) : view.kind === 'settings' ? (
						<Settings state={state} dispatch={dispatch} onSetUpMachine={onSetUp} />
					) : (
						<PhoneHome state={state} dispatch={dispatch} />
					)}
				</main>
			</div>
			<PhoneBar
				state={state}
				dictation={dictation}
				box={box}
				hasChips={IS_LARGE_SCREEN && !isNarrow}
				send={send}
			/>
		</div>
	);
};
