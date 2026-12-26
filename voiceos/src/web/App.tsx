import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import { Card } from './components/Card.js';
import { ConnectionBanner } from './components/ConnectionBanner.js';
import { ChatTab } from './components/ChatTab.js';
import { Home } from './home/Home.js';
import { OsTab } from './os/OsTab.js';
import { Opening, isReducedMotion } from './home/Opening.js';
import { IS_PHONE, IS_PHONE_LINK } from './phone.js';
import { decideOpening, type Half, readOpening, writeLastHalf } from './home/prefs.js';
import { ChatMoment } from './home/ChatMoment.js';
import {
	BOARD,
	type SetupPage,
	type Navigate,
	type Route,
	matchRoute,
	toView,
	toChatRoute,
	useRoute,
	viewKey,
} from './router.js';
import { SetupShell } from './setup/SetupShell.js';
import { useConnection } from './use-connection.js';
import { useWindowControls } from './use-window-controls.js';

// Read once: a fresh load of / is the only place the opening plays and what crew opens on applies.
const FIRST_ROUTE = matchRoute(location.pathname, location.search);
const isFreshHome = FIRST_ROUTE.half === 'home';
// Coming back from the Voice OS tab mounts Chat and Set up again: the opening and what crew
// opens on still belong to the first Home of the load only.
const once = { hasOpened: !isFreshHome, isFreshLoad: isFreshHome };

// How long a page waits for crew's server before it says so.
const SLOW_CONNECT_MS = 1_000;

// True once `isWaiting` has held for `ms`: a short wait shows nothing at all.
const useIsLate = (isWaiting: boolean, ms: number): boolean => {
	const [isLate, setIsLate] = useState(false);

	useEffect(() => {
		if (!isWaiting) {
			setIsLate(false);

			return;
		}

		const timer = setTimeout(() => setIsLate(true), ms);

		return () => clearTimeout(timer);
	}, [isWaiting, ms]);

	return isLate;
};

interface HalvesProps {
	route: Exclude<Route, { half: 'os' }>;
	navigate: Navigate;
}

// Home, Chat and Set up: the halves that read the page's State over its WebSocket.
const Halves = ({ route, navigate }: HalvesProps) => {
	const { state, status, send, dispatch, sendBinary, dictationFeed } = useConnection();
	// The "Chat" wordmark moment, played going into Chat.
	const [isMomentShown, setIsMomentShown] = useState(false);
	// Stable, so a state message mid-moment does not restart its timers.
	const endMoment = useCallback(() => setIsMomentShown(false), []);
	// Going into Chat plays its moment once per page load: after that the crew mark and the
	// Chat card just go there (a reload plays it again).
	const hasEnteredChat = useRef(false);
	const enterChatMoment = useCallback(() => {
		if (hasEnteredChat.current || isReducedMotion()) {
			return;
		}

		hasEnteredChat.current = true;
		setIsMomentShown(true);
	}, []);
	// "Fix with Claude" from the first run: Set up's chat takes it, through its own busy check.
	const [pendingAsk, setPendingAsk] = useState<string | null>(null);
	const viewNow = state ? viewKey(state.view) : null;
	const lastPushed = useRef<string | null>(null);

	// Demos and screenshots: window.voiceos.say("…") comes back as a dictation's words, into this
	// tab's box. The server ignores it unless it runs with VOICEOS_DEBUG_SPEECH=1.
	useEffect(() => {
		const debug = {
			say: (text: string, holdMs?: number) => send({ type: 'simulate_speech', text, holdMs }),
		};

		Object.assign(window, { voiceos: debug });

		return () => {
			Reflect.deleteProperty(window, 'voiceos');
		};
	}, [send]);

	// A Chat address the developer opened (a link, a reload, back): the server's view follows it.
	// Bare /voice names no screen: it shows whatever every tab is showing.
	const routeViewKey = route.half === 'chat' ? viewKey(route.view) : null;

	useEffect(() => {
		// A phone's link keeps its address: it is the installed app's start address, key and all.
		if (route.half !== 'chat' || !state || routeViewKey === null || IS_PHONE_LINK) {
			return;
		}

		if (routeViewKey === viewKey(state.view)) {
			return;
		}

		if (route.view.kind === 'active') {
			if (IS_PHONE) {
				return;
			}

			navigate({ half: 'chat', view: toChatRoute(state.view) }, { replace: true });

			return;
		}

		if (lastPushed.current !== routeViewKey) {
			lastPushed.current = routeViewKey;
			dispatch({ type: 'switch_view', view: toView(route.view) });
		}
		// Only when the address changes, or the first state arrives.
	}, [routeViewKey, state === null]);

	// The server's view moved (a click, another tab): the address follows it. Never on a phone, where the
	// back button is a mark on the history entry (use-phone-history.ts) that a new address would wipe.
	useEffect(() => {
		if (route.half !== 'chat' || !state || viewNow === null) {
			return;
		}

		lastPushed.current = null;

		if (!IS_PHONE && viewNow !== routeViewKey) {
			navigate({ half: 'chat', view: toChatRoute(state.view) }, { replace: true });
		}
	}, [viewNow]);

	const goHome = useCallback(() => navigate({ half: 'home' }), [navigate]);

	// crew's title opens a fresh load of / once: leaving Home, or its fade ending, is the end of it,
	// so the crew mark never plays it again until the next reload.
	const [hasOpened, setHasOpened] = useState(once.hasOpened);
	const isOpening = route.half === 'home' && !hasOpened;
	const endOpening = useCallback(() => {
		once.hasOpened = true;
		setHasOpened(true);
	}, []);

	useEffect(() => {
		if (route.half !== 'home') {
			once.hasOpened = true;
			setHasOpened(true);
		}
	}, [route.half]);
	const isSlowToConnect = useIsLate(state === null, SLOW_CONNECT_MS);

	// Only the first Home of a fresh load of / may be replaced: the crew mark always shows Home.
	const openChosenHalf = useCallback(
		(isFirstRun: boolean) => {
			const isFresh = once.isFreshLoad;

			once.isFreshLoad = false;

			const half = decideOpening({ isFreshHome: isFresh, opening: readOpening(), isFirstRun });

			if (half === 'os') {
				navigate({ half, screen: null }, { replace: true });
			} else if (half === 'chat' && state) {
				navigate({ half, view: toChatRoute(state.view) }, { replace: true });
			}
		},
		[navigate, state],
	);

	const pick = useCallback(
		(half: Half) => {
			writeLastHalf(half);

			if (half === 'setup') {
				navigate({ half: 'setup', machine: LOCAL_MACHINE, page: BOARD });

				return;
			}

			if (half === 'os') {
				navigate({ half: 'os', screen: null });

				return;
			}

			enterChatMoment();
			navigate({ half: 'chat', view: state ? toChatRoute(state.view) : { kind: 'active' } });
		},
		[navigate, state, enterChatMoment],
	);

	const openSetup = useCallback(
		(machine: string) => navigate({ half: 'setup', machine, page: { page: 'machine' } }),
		[navigate],
	);

	// Activated and shown in one input (no switch offer from a click): a worktree crew made moments
	// ago that crew's server has not listed yet is held until it has, then opened. The address follows
	// the view.
	const openVoice = (ref: string) => {
		dispatch({ type: 'activate', ref, open: true });
		navigate({ half: 'chat', view: { kind: 'session', ref } });
	};

	// From the first run, which is Home: the same as choosing a half on the launcher.
	const openVoiceFromHome = (ref: string) => {
		writeLastHalf('chat');

		enterChatMoment();
		openVoice(ref);
	};

	const goSetup = (page: SetupPage = BOARD) => {
		writeLastHalf('setup');
		navigate({ half: 'setup', machine: LOCAL_MACHINE, page });
	};

	const markOnboarded = () => dispatch({ type: 'set_onboarded', onboarded: true });

	const askSetupClaude = (prompt: string) => {
		setPendingAsk(prompt);
		navigate({ half: 'setup', machine: LOCAL_MACHINE, page: { page: 'chat' } });
	};

	if (status === 'unauthorized') {
		return (
			<Card title="Open crew from a terminal">
				<p>
					This browser has no crew session. Run <code>crew</code> in a terminal and open the link it
					prints.
				</p>
			</Card>
		);
	}

	// One tree whatever the connection: the title stays mounted from the first frame to its fade, so
	// a fresh load of / waits under it instead of flashing "Connecting…" first. Anywhere else the page
	// stays black, and says it is waiting only once the wait is long enough to notice.
	return (
		<>
			{state ? (
				<>
					{route.half === 'home' && (
						<Home
							state={state}
							onPick={pick}
							onStage={openChosenHalf}
							openVoice={openVoiceFromHome}
							askClaude={askSetupClaude}
							goSetup={() => goSetup()}
							goImport={() => goSetup({ page: 'import' })}
							markOnboarded={markOnboarded}
						/>
					)}
					{route.half === 'chat' && (
						<ChatTab
							state={state}
							isConnected={status === 'open'}
							connectionStatus={status}
							send={send}
							sendBinary={sendBinary}
							dictationFeed={dictationFeed}
							onHome={goHome}
							onPick={pick}
							onSetUp={openSetup}
							onNewWorkstream={() => goSetup({ page: 'workstream-new' })}
						/>
					)}
					{route.half === 'setup' && (
						<SetupShell
							state={state}
							route={route}
							navigate={navigate}
							send={send}
							openVoice={openVoice}
							pendingAsk={pendingAsk}
							onAskTaken={() => setPendingAsk(null)}
						/>
					)}
					{route.half !== 'chat' && <ConnectionBanner status={status} />}
					{isMomentShown && <ChatMoment onDone={endMoment} />}
				</>
			) : (
				!isOpening &&
				isSlowToConnect && (
					<Card title="Connecting…">
						<p>Waiting for crew's server.</p>
					</Card>
				)
			)}
			{isOpening && <Opening isHeld={state === null} onDone={endOpening} />}
		</>
	);
};

const App = () => {
	useWindowControls();
	const { route, navigate } = useRoute();
	const goHome = useCallback(() => navigate({ half: 'home' }), [navigate]);

	// The Voice OS tab reads only the chat API: it never opens the page's WebSocket.
	return route.half === 'os' ? (
		<OsTab screen={route.screen} onHome={goHome} />
	) : (
		<Halves route={route} navigate={navigate} />
	);
};

const root = document.getElementById('root');

if (root) {
	createRoot(root).render(<App />);
}
