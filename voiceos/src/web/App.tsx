import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { isActive } from '../shared/active.js';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import { Card } from './components/Card.js';
import { ConnectionBanner } from './components/ConnectionBanner.js';
import { Home } from './home/Home.js';
import { OsTab } from './os/OsTab.js';
import { Opening } from './home/Opening.js';
import { type Half, readOpening, writeLastHalf } from './home/prefs.js';
import {
	BOARD,
	type SetupPage,
	type Navigate,
	type Route,
	matchRoute,
	buildPath,
	useRoute,
} from './router.js';
import { SetupShell } from './setup/SetupShell.js';
import type { Screen } from './os/nav.js';
import { useConnection } from './use-connection.js';
import { useWindowControls } from './use-window-controls.js';

// A fresh load of / is the only place what crew opens on applies: the crew mark always shows Home.
if (matchRoute(location.pathname, location.search).half === 'home' && readOpening() === 'chat') {
	history.replaceState(null, '', buildPath({ half: 'chat', screen: null }));
}

// The opening plays on a fresh load of / alone. Kept outside the tree: coming back from Chat mounts Home
// and Set up again.
const once = {
	hasOpened: matchRoute(location.pathname, location.search).half !== 'home',
};

// How long a session just made may take to be listed before Chat opens on its list instead.
const OPEN_CHAT_WAIT_MS = 5_000;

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
	route: Exclude<Route, { half: 'chat' }>;
	navigate: Navigate;
}

// Home and Set up: the halves that read the page's State over its WebSocket.
const Halves = ({ route, navigate }: HalvesProps) => {
	const { state, status, send, dispatch } = useConnection();
	// "Fix with Claude" from the first run: Set up's chat takes it, through its own busy check.
	const [pendingAsk, setPendingAsk] = useState<string | null>(null);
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

	const pick = useCallback(
		(half: Half) => {
			writeLastHalf(half);

			if (half === 'setup') {
				navigate({ half: 'setup', machine: LOCAL_MACHINE, page: BOARD });

				return;
			}

			navigate({ half: 'chat', screen: null });
		},
		[navigate],
	);

	// Activated first, and opened once it is: crew made it moments ago, and its server may not have listed
	// it yet (the activation is held until it has). Going elsewhere meanwhile drops it.
	const [openingRef, setOpeningRef] = useState<string | null>(null);
	const isOpeningActive = state !== null && openingRef !== null && isActive(state, openingRef);

	const openChat = (ref: string) => {
		dispatch({ type: 'activate', ref });
		setOpeningRef(ref);
	};

	useEffect(() => setOpeningRef(null), [route]);

	useEffect(() => {
		if (openingRef === null) {
			return;
		}

		const open = (screen: Screen | null) => {
			writeLastHalf('chat');
			navigate({ half: 'chat', screen });
		};

		if (isOpeningActive) {
			open({ kind: 'session', ref: openingRef });

			return;
		}

		// Offline the activation still waits in this page's outbox, which leaving for Chat would drop.
		if (status !== 'open') {
			return;
		}

		const timer = setTimeout(() => open(null), OPEN_CHAT_WAIT_MS);

		return () => clearTimeout(timer);
	}, [openingRef, isOpeningActive, status, navigate]);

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
							openChat={openChat}
							askClaude={askSetupClaude}
							goSetup={() => goSetup()}
							goImport={() => goSetup({ page: 'import' })}
							markOnboarded={markOnboarded}
						/>
					)}
					{route.half === 'setup' && (
						<SetupShell
							state={state}
							route={route}
							navigate={navigate}
							send={send}
							openChat={openChat}
							pendingAsk={pendingAsk}
							onAskTaken={() => setPendingAsk(null)}
						/>
					)}
					<ConnectionBanner status={status} />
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

	// Chat reads only the chat API: it never opens the page's WebSocket.
	return route.half === 'chat' ? (
		<OsTab screen={route.screen} onHome={goHome} />
	) : (
		<Halves route={route} navigate={navigate} />
	);
};

const root = document.getElementById('root');

if (root) {
	createRoot(root).render(<App />);
}
