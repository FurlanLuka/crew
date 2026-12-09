// The Voice OS tab: a generative-ui workspace drawn in the tab's own layout. The group in play is the
// big card (its main pane) and the card beside it (its side pane); parked groups are the rail's text entries
// on the left. Back goes to the newest of them; ⌘Z and a toast's Undo undo. A click and words said
// take the same path: the session server picks the tool, and the browser runs it against the chat
// API (client.ts), never the page's State or WebSocket. Without the generative-ui key the tab says
// how to set one; Chat stays the tab that works without it.
import {
	useDictation,
	useSessionClient,
	useWorkspace,
} from '@furlanluka/gen-ui-react/use-workspace';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '../components/Card.js';
import { countOf } from '../count.js';
import { IS_PHONE } from '../phone.js';
import { usePhoneHistory } from '../use-phone-history.js';
import { type ApiRequest, describeRefusal } from './adapt.js';
import { type ActResult, createOsClient, type OsClient } from './client.js';
import { backTarget, followCentre } from './back-stack.js';
import { ConnectionLine } from './ConnectionLine.js';
import { addressRootRef, GenuiWorkspace } from './GenuiWorkspace.js';
import { HistoryRail, hasRailEntries, ListButtons } from './HistoryRail.js';
import { LoadingCard } from './LoadingCard.js';
import { KEYS_SETTINGS_PATH, type Screen, screenPath } from './nav.js';
import { listNeeds } from './needs.js';
import { type OsActions, OsActionsContext, OverviewContext, useOverview } from './os-context.js';
import { OsToasts } from './OsToasts.js';
import { PaneView } from './PaneView.js';
import { TOOL } from '../../shared/genui-tools.js';
import { openingOf } from './tools/opening.js';
import { ROOT } from './tools/registry.js';
import { screenOfPane } from './tools/screens.js';
import { useAutoVoice } from './use-auto-voice.js';
import { useGenuiConfig } from './use-genui-config.js';
import { useRootChip } from './use-root-chip.js';
import { OsClientContext, useStreamStatus, useOsClient } from './use-os.js';
import { useOverviewData } from './use-overview.js';
import { type Toast, useToasts } from './use-toasts.js';

// A first connect slower than this is said: crew's server, or the session server, is likely down.
const SLOW_CONNECT_MS = 1_200;

// One client for the page, like the workspace it feeds: started while the tab shows, stopped when it
// does not, its cache kept for the next visit.
let pageClient: OsClient | null = null;

const sharedClient = (): OsClient => {
	pageClient ??= createOsClient();

	return pageClient;
};

interface OsTabProps {
	// The screen the address names; null opens on Sessions.
	screen: Screen | null;
	onHome: () => void;
}

export const OsTab = ({ screen, onHome }: OsTabProps) => {
	const client = sharedClient();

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

// Where the generative-ui keys come from: an account there, and one key allowing each page origin.
const KEYS_DASHBOARD = 'https://platform.voiceos.lukafurlan.com';

const NoKeyCard = () => (
	<div className="os os-nokey">
		<Card title="Voice OS needs its generative-ui key">
			<p>
				This tab runs through a generative-ui session server. Make an account at{' '}
				<a href={KEYS_DASHBOARD} target="_blank" rel="noreferrer">
					{KEYS_DASHBOARD.replace('https://', '')}
				</a>{' '}
				and a key that allows this page's address, then add it in Settings → Keys, or on this Mac:
			</p>
			<pre>
				<code>pbpaste | crew server keys set genui</code>
			</pre>
			<p>
				<button
					type="button"
					className="btn primary"
					onClick={() => location.assign(KEYS_SETTINGS_PATH)}
				>
					Open Settings → Keys
				</button>
			</p>
			<p className="c-dim">
				The tab picks the key up when you come back to it. Chat works without it. With{' '}
				<code>crew server keys set genui-announce</code> too, this tab also hears what your sessions
				finish.
			</p>
		</Card>
	</div>
);

interface OsShellProps {
	initial: Screen | null;
	onHome: () => void;
}

// Where a fresh tab at a bare /os opens, and where closing the last card lands: the sessions in play,
// never one picked for the developer.
const SESSIONS: Screen = { kind: 'list', list: 'sessions' };

const OsShell = ({ initial, onHome }: OsShellProps) => {
	const client = useOsClient();
	const status = useStreamStatus();
	const overview = useOverviewData();
	const genui = useGenuiConfig(client);
	const { toasts, toast } = useToasts();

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

	const actions = useMemo<OsActions>(() => ({ act, toast, isPhone: IS_PHONE }), [act, toast]);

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

	if (genui.status === 'off') {
		return <NoKeyCard />;
	}

	if (genui.status !== 'ready' || !overview.isLoaded) {
		return (
			<div className="os">
				{genui.status === 'error' ? <LoadingCard text={genui.message} isError /> : <LoadingCard />}
			</div>
		);
	}

	const start = initial ?? SESSIONS;

	return (
		<OverviewContext.Provider value={overview}>
			<OsActionsContext.Provider value={actions}>
				<GenuiWorkspace config={genui.config} start={start}>
					<OsLayout start={start} address={initial} onHome={onHome} toasts={toasts} />
				</GenuiWorkspace>
			</OsActionsContext.Provider>
		</OverviewContext.Provider>
	);
};

interface OsLayoutProps {
	start: Screen;
	// What the address named when the tab opened: a link or a reload lands on it, even when the
	// session server kept another screen.
	address: Screen | null;
	onHome: () => void;
	toasts: Toast[];
}

const OsLayout = ({ start, address, onHome, toasts }: OsLayoutProps) => {
	const { connection, notice, view, voice } = useWorkspace();
	const genui = useSessionClient();
	const overview = useOverview();
	const crewStatus = useStreamStatus();
	const isCrewDown = crewStatus === 'reconnecting';
	// A card opened beside would end a dictation and drop its words.
	const isDictating = useDictation() !== null;
	const confirmRef = useRef<HTMLDivElement>(null);
	const needs = useMemo(() => listNeeds(overview), [overview]);
	const isSlow = useIsLate(connection === 'connecting', SLOW_CONNECT_MS);
	const [centre, ...parked] = view?.groups ?? [];
	// No rail until something is parked: the big card takes the width, the lists sit in the top bar.
	const hasRail = hasRailEntries(parked);
	const main = centre?.panes[0];
	const side = centre?.panes[1];
	const hasStarted = useRef(false);
	const roots = useRootChip();
	const blockedVoice = useAutoVoice();

	// A fresh workspace opens where it starts: the address, else Sessions. A kept one opens on the
	// address when it names another screen than the one in play.
	useEffect(() => {
		if (hasStarted.current || connection !== 'open' || !view) {
			return;
		}

		hasStarted.current = true;

		const inPlay = view.groups[0]?.panes[0];
		const opening = openingOf({
			start,
			address,
			inPlay: inPlay ? screenOfPane(inPlay) : null,
			hasPane: Boolean(inPlay),
			builtFor: addressRootRef(),
		});

		if (opening?.kind === 'root') {
			roots.run(opening.id);
		} else if (opening && inPlay) {
			genui.runAction(inPlay.id, inPlay.resultId, opening.actionId, { ref: opening.ref });
		}
	}, [connection, view, start, address, roots, genui]);

	// Closing the last card lands on Sessions, never an empty stage. Only once a card has shown, so the
	// opening above is never raced, and once per emptying until the chip is taken.
	const hadPane = useRef(false);

	useEffect(() => {
		if (main) {
			hadPane.current = true;

			return;
		}

		if (!hadPane.current || connection !== 'open' || !view || view.pendingLabel) {
			return;
		}

		hadPane.current = !roots.run(ROOT.sessions);
	}, [main, connection, view, roots]);

	// Needs you sits beside what is open, and its button closes it again.
	const toggleNeeds = () => {
		if (side?.tool === TOOL.needsYou) {
			genui.close(side.id);
		} else if (main) {
			genui.runAction(main.id, main.resultId, 'needs');
		} else {
			roots.run(ROOT.needs);
		}
	};

	// The address follows the big card, so a reload or a link lands on it.
	useEffect(() => {
		const path = screenPath(main ? screenOfPane(main) : null);

		if (location.pathname.startsWith('/os') && location.pathname !== path) {
			// The state stays: on a phone it holds the entry the phone's back pops.
			history.replaceState(history.state, '', path);
		}
	}, [main]);

	// Back is a way through what was open, not undo: it walks back the groups that were in play, each
	// once, so it runs out (back-stack.ts). Undoing a change is ⌘Z or a toast's Undo.
	const [stack, setStack] = useState<string[]>([]);
	const isBacking = useRef(false);
	const centreId = centre?.id ?? null;
	const liveIds = (view?.groups ?? []).map((group) => group.id).join(' ');

	useEffect(() => {
		const isBack = isBacking.current;

		isBacking.current = false;
		setStack((current) => followCentre(current, centreId, isBack, new Set(liveIds.split(' '))));
	}, [centreId, liveIds]);

	const target = backTarget(stack);
	const back = useCallback(() => {
		if (target) {
			isBacking.current = true;
			genui.focus(target);
		}
	}, [genui, target]);

	// A phone's own back (Android's gesture, Safari's edge swipe) is Back.
	const mainNow = useRef(main);

	mainNow.current = main;
	usePhoneHistory(IS_PHONE && target ? 1 : 0, back, () =>
		history.replaceState(
			history.state,
			'',
			screenPath(mainNow.current ? screenOfPane(mainNow.current) : null),
		),
	);

	const pendingLabel = view?.pendingLabel ?? null;

	// ⌘Z (Ctrl+Z) undoes a step, unless the developer is undoing their own typing or dictating (the
	// step back would end the dictation); Esc cancels a confirmation, else closes the card beside.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && !event.defaultPrevented && pendingLabel) {
				event.preventDefault();
				genui.confirm('no');

				return;
			}

			if (isTyping(event.target)) {
				return;
			}

			if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
				event.preventDefault();

				if (!isDictating) {
					genui.undo();
				}
			} else if (event.key === 'Escape' && !event.defaultPrevented && side) {
				genui.close(side.id);
			}
		};

		window.addEventListener('keydown', onKey);

		return () => window.removeEventListener('keydown', onKey);
	}, [genui, side, pendingLabel, isDictating]);

	// A confirmation takes the keyboard: Enter on its Cancel, Esc cancels it too.
	useEffect(() => {
		if (pendingLabel) {
			confirmRef.current?.querySelector<HTMLButtonElement>('button.os-confirm-no')?.focus();
		}
	}, [pendingLabel]);

	return (
		<div className={`os ${IS_PHONE ? 'os-phone' : ''}`} data-side={side?.tool ?? ''}>
			<header className="os-top">
				{/* The phone's own back is Back (usePhoneHistory): its bar is the wordmark alone. */}
				<button type="button" className="os-brand" title="Home" onClick={onHome}>
					crew <span>Voice OS</span>
				</button>
				{!hasRail && <ListButtons className="os-top-lists" isDisabled={isCrewDown} />}
				<span className="os-grow" />
				{needs.length > 0 && (
					<button
						type="button"
						className="btn needs sm"
						aria-pressed={side?.tool === TOOL.needsYou}
						disabled={isDictating && side?.tool !== TOOL.needsYou}
						onClick={toggleNeeds}
					>
						<span className="dot needs" />
						{countOf(needs.length, 'needs', 'need')} you
					</button>
				)}
				{!IS_PHONE && (
					<button
						type="button"
						className="btn ghost sm os-back"
						disabled={!target}
						title="Back to what was open before (⌘Z undoes)"
						onClick={back}
					>
						← Back <span className="os-kbd">⌘Z</span>
					</button>
				)}
			</header>
			<ConnectionLine connection={connection} notice={notice} isSlow={isSlow} />
			{blockedVoice ? (
				// Voice that started by itself and never got the mic: a tap is what the browser waits for.
				<div className="os-conn crit os-voice-hint" role="alert">
					<span className="dot needs" /> <strong>Tap the mic to start voice</strong>
					{(blockedVoice.message || voice.message) && (
						<span className="c-dim">{blockedVoice.message || voice.message}</span>
					)}
				</div>
			) : (
				voice.status === 'error' && (
					<div className="os-conn crit" role="alert">
						<span className="dot needs" /> {voice.message || 'Voice could not start.'}
					</div>
				)
			)}
			{pendingLabel && (
				<div
					ref={confirmRef}
					className="os-confirm"
					role="alertdialog"
					aria-label="Confirm"
					aria-describedby="os-confirm-text"
				>
					<span id="os-confirm-text">{pendingLabel}</span>
					<button type="button" className="btn sm primary" onClick={() => genui.confirm('yes')}>
						Yes
					</button>
					<button
						type="button"
						className="btn sm ghost os-confirm-no"
						onClick={() => genui.confirm('no')}
					>
						Cancel
					</button>
				</div>
			)}
			<div className="os-body" data-rail={hasRail ? 'on' : 'off'}>
				{hasRail && <HistoryRail parked={parked} isOffline={isCrewDown} />}
				{main ? (
					<PaneView key={main.id} pane={main} isMain side={side ?? null} />
				) : (
					<LoadingCard text={connection === 'open' ? 'Opening…' : 'Connecting…'} />
				)}
				{side && main && <PaneView key={side.id} pane={side} isMain={false} side={null} />}
			</div>
			<OsToasts toasts={toasts} />
		</div>
	);
};
