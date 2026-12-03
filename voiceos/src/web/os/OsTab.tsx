// The Voice OS tab: one big card in the middle (a session, a task or a list), the cards it replaced
// as miniatures on the left, one side card beside it, and a top bar with only what needs you and
// Back. Its data comes only through the chat API (client.ts); never the page's State or WebSocket.
// Files go up through the page's /api/attach, the one upload both tabs share.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '../components/Card.js';
import { countOf } from '../count.js';
import { IS_PHONE } from '../phone.js';
import { usePhoneHistory } from '../use-phone-history.js';
import { type ActResult, createOsClient } from './client.js';
import { type ApiRequest, describeRefusal } from './adapt.js';
import { pickStart } from './lists.js';
import type { Tone } from './look.js';
import { listNeeds } from './needs.js';
import { HistoryRail } from './HistoryRail.js';
import { MainCard } from './MainCard.js';
import {
	EMPTY_NAV,
	type Nav,
	type Screen,
	type Side,
	canGoBack,
	forgetScreen,
	goBack,
	openScreen,
	screenPath,
	setSide,
	startAt,
	toggleSide,
} from './nav.js';
import { type OsActions, OsActionsContext, type Overview, OverviewContext } from './os-context.js';
import { SideCard } from './SideCards.js';
import { OsClientContext, useConnectionStatus, useOsClient, useResource } from './use-os.js';

const TOAST_MS = 4_000;
// A first connect slower than this is said: crew's server is likely not running.
const SLOW_CONNECT_MS = 1_200;

interface Toast {
	id: number;
	text: string;
	tone: Tone;
}

interface OsTabProps {
	// The screen the address names; null opens on what needs you.
	screen: Screen | null;
	onHome: () => void;
}

export const OsTab = ({ screen, onHome }: OsTabProps) => {
	const client = useMemo(() => createOsClient(), []);

	useEffect(() => {
		client.start();

		return client.stop;
	}, [client]);

	return (
		<OsClientContext.Provider value={client}>
			<OsShell initial={screen} onHome={onHome} />
		</OsClientContext.Provider>
	);
};

const useOverviewData = (): Overview => {
	const sessions = useResource({ kind: 'sessions' });
	const asks = useResource({ kind: 'asks' });
	const denials = useResource({ kind: 'denials' });
	const workstreams = useResource({ kind: 'workstreams' });
	const tasks = useResource({ kind: 'tasks' });
	const machines = useResource({ kind: 'machines' });

	return useMemo(
		() => ({
			sessions: sessions?.data?.sessions ?? [],
			asks: asks?.data?.asks ?? [],
			denials: denials?.data?.denials ?? [],
			workstreams: workstreams?.data?.workstreams ?? [],
			tasks: tasks?.data?.tasks ?? [],
			machines: machines?.data?.machines ?? [],
			// Settled: each list has its data or its refusal; a failed one never holds the tab on Loading.
			isLoaded: [sessions, asks, denials, workstreams, tasks, machines].every(
				(entry) => entry?.status === 'ready' || entry?.status === 'error',
			),
			error:
				[sessions, asks, denials, workstreams, tasks, machines].find(
					(entry) => entry?.status === 'error',
				)?.message ?? null,
		}),
		[sessions, asks, denials, workstreams, tasks, machines],
	);
};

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

const isTyping = (target: EventTarget | null): boolean =>
	target instanceof HTMLElement &&
	(target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);

interface OsShellProps {
	initial: Screen | null;
	onHome: () => void;
}

const OsShell = ({ initial, onHome }: OsShellProps) => {
	const client = useOsClient();
	const status = useConnectionStatus();
	const overview = useOverviewData();
	const [nav, setNav] = useState<Nav>(() => (initial ? startAt(EMPTY_NAV, initial) : EMPTY_NAV));
	const [toasts, setToasts] = useState<Toast[]>([]);
	const toastId = useRef(0);
	const toastTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
	const isSlow = useIsLate(status === 'connecting', SLOW_CONNECT_MS);
	const needs = useMemo(() => listNeeds(overview), [overview]);

	// Nothing named: it opens on the oldest thing that needs you, once the lists are in.
	useEffect(() => {
		if (!nav.screen && overview.isLoaded && !overview.error) {
			setNav((current) => startAt(current, pickStart(needs, overview.sessions)));
		}
	}, [nav.screen, overview.isLoaded]);

	// A session that is gone leaves the miniatures and the steps Back could land on.
	useEffect(() => {
		if (!overview.isLoaded || overview.error) {
			return;
		}

		const refs = new Set(overview.sessions.map((session) => session.ref));

		setNav((current) =>
			forgetScreen(current, (each) => each.kind === 'session' && !refs.has(each.ref)),
		);
	}, [overview.sessions, overview.isLoaded]);

	// The address follows the big card, so a reload lands on it; the tab keeps its own steps.
	useEffect(() => {
		const path = screenPath(nav.screen);

		if (location.pathname.startsWith('/os') && location.pathname !== path) {
			// The state stays: on a phone it holds the entry the phone's back pops.
			history.replaceState(history.state, '', path);
		}
	}, [nav.screen]);

	const toast = useCallback((text: string, tone: Tone = 'off') => {
		toastId.current += 1;
		const id = toastId.current;

		setToasts((current) => [...current.slice(-3), { id, text, tone }]);
		const timer = setTimeout(() => {
			toastTimers.current.delete(timer);
			setToasts((current) => current.filter((each) => each.id !== id));
		}, TOAST_MS);

		toastTimers.current.add(timer);
	}, []);

	useEffect(() => {
		const timers = toastTimers.current;

		return () => {
			for (const timer of timers) {
				clearTimeout(timer);
			}
		};
	}, []);

	const act = useCallback(
		async (request: ApiRequest, done?: string): Promise<ActResult> => {
			const result = await client.act(request.method, request.path, request.body);

			if (!result.ok) {
				toast(describeRefusal(result.code, result.message), 'needs');
			} else if (done) {
				toast(done, 'good');
			}

			return result;
		},
		[client, toast],
	);

	const back = useCallback(() => setNav(goBack), []);

	// A phone's own back (Android's gesture, Safari's edge swipe) goes back a step while there is one.
	// Its own pop lands on the entry under the held one, whose address is an older screen's.
	const screenNow = useRef(nav.screen);

	screenNow.current = nav.screen;
	usePhoneHistory(IS_PHONE && canGoBack(nav) ? 1 : 0, back, () =>
		history.replaceState(history.state, '', screenPath(screenNow.current)),
	);

	const actions = useMemo<OsActions>(
		() => ({
			open: (next: Screen, side?: Side) => setNav((current) => openScreen(current, next, side)),
			toggleSide: (side: Side) => setNav((current) => toggleSide(current, side)),
			setSide: (side: Side | null) => setNav((current) => setSide(current, side)),
			act,
			toast,
			side: nav.side,
			isPhone: IS_PHONE,
		}),
		[act, toast, nav.side],
	);

	// ⌘Z (Ctrl+Z) goes back a step, unless the developer is undoing their own typing; Esc closes the
	// side card.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (isTyping(event.target)) {
				return;
			}

			if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
				event.preventDefault();
				back();
			} else if (event.key === 'Escape' && !event.defaultPrevented) {
				setNav((current) => (current.side ? setSide(current, null) : current));
			}
		};

		window.addEventListener('keydown', onKey);

		return () => window.removeEventListener('keydown', onKey);
	}, [back]);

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

	const isBack = canGoBack(nav);

	return (
		<OverviewContext.Provider value={overview}>
			<OsActionsContext.Provider value={actions}>
				<div className={`os ${IS_PHONE ? 'os-phone' : ''}`} data-side={nav.side?.kind ?? ''}>
					<header className="os-top">
						{IS_PHONE && isBack ? (
							<button type="button" className="os-icon-btn" aria-label="Back" onClick={back}>
								<svg viewBox="0 0 24 24" aria-hidden="true">
									<path d="m15 6-6 6 6 6" />
								</svg>
							</button>
						) : (
							<button type="button" className="os-brand" title="Home" onClick={onHome}>
								crew <span>Voice OS</span>
							</button>
						)}
						<span className="os-grow" />
						{needs.length > 0 && (
							<button
								type="button"
								className="btn danger sm"
								aria-pressed={nav.side?.kind === 'needs'}
								onClick={() => actions.toggleSide({ kind: 'needs' })}
							>
								<span className="dot ask" />
								{countOf(needs.length, 'needs', 'need')} you
							</button>
						)}
						{!IS_PHONE && (
							<button
								type="button"
								className="btn ghost sm os-back"
								disabled={!isBack}
								aria-keyshortcuts="Meta+Z Control+Z"
								onClick={back}
							>
								← Back <span className="os-kbd">⌘Z</span>
							</button>
						)}
					</header>
					{isSlow && (
						<div className="os-conn crit" role="alert">
							<span className="dot needs" /> Can't reach crew's server. Run <code>crew</code> in a
							terminal.
						</div>
					)}
					{status === 'reconnecting' && (
						<div className="os-conn" role="status">
							<span className="dot running" /> Reconnecting to Voice OS… what you see may be out of
							date.
						</div>
					)}
					<div className="os-body">
						<HistoryRail recent={nav.recent} />
						<MainCard screen={nav.screen} error={overview.error} />
						{nav.side && nav.screen && <SideCard side={nav.side} screen={nav.screen} />}
					</div>
					<div className="os-toasts" role="status">
						{toasts.map((each) => (
							<div key={each.id} className="os-toast">
								<span className={`dot ${each.tone}`} />
								<span>{each.text}</span>
							</div>
						))}
					</div>
				</div>
			</OsActionsContext.Provider>
		</OverviewContext.Provider>
	);
};
