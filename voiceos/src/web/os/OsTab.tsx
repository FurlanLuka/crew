// The Voice OS tab: a workspace of cards drawn in the tab's own layout. The group in play is the
// big card (its main pane) and the card beside it (its side pane); parked groups are the rail's text entries
// on the left. Back goes to the newest of them; ⌘Z and a toast's Undo undo. A click and words said
// take the same path: crew's server picks the tool (src/os), and the browser runs it against the chat
// API (client.ts), never the page's State or WebSocket. The voice keys are optional: without them there
// is no talking to it, and everything else works.
import { useDictation, useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '../components/Card.js';
import { countOf } from '../count.js';
import { canDictate, canTalk } from '../../shared/voice-keys.js';
import { GearIcon } from '../components/GearIcon.js';
import { isStandalone, readInstallDismissed } from '../components/phone/InstallGuide.js';
import { isPhonePath, shouldShowInstall } from '../phone.js';
import { useIsSmall } from '../small-screen.js';
import { usePhoneHistory } from '../use-phone-history.js';
import { type ApiRequest, describeRefusal } from './adapt.js';
import { type ActResult, createOsClient, type OsClient } from './client.js';
import { backTarget, followCentre } from './back-stack.js';
import { ConnectionLine } from './ConnectionLine.js';
import { addressRootRef, OsWorkspace } from './OsWorkspace.js';
import { HistoryRail, hasRailEntries, ListButtons } from './HistoryRail.js';
import { LoadingCard } from './LoadingCard.js';
import { type Screen, screenPath } from './nav.js';
import { listNeeds } from './needs.js';
import {
	type OsActions,
	OsActionsContext,
	OverviewContext,
	useOsActions,
	useOverview,
} from './os-context.js';
import { OsInstallGuide } from './OsInstallGuide.js';
import { OsToasts } from './OsToasts.js';
import { PaneView } from './PaneView.js';
import { TOOL } from '../../shared/os-tools.js';
import { openingOf } from './tools/opening.js';
import { ROOT } from './tools/registry.js';
import { openByRefActionOf } from './tools/session-tools.js';
import { screenOfPane } from './tools/screens.js';
import { onStart } from './started.js';
import { useAutoVoice } from './use-auto-voice.js';
import { useOsConfig } from './use-os-config.js';
import { useRootChip } from './use-root-chip.js';
import { OsClientContext, useStreamStatus, useOsClient } from './use-os.js';
import { useOverviewData } from './use-overview.js';
import { type Toast, useToasts } from './use-toasts.js';

// A first connect slower than this is said: crew's server is likely busy.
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
	const [isInstallShown, setIsInstallShown] = useState(() =>
		shouldShowInstall({
			isPhoneLink: isPhonePath(location.pathname),
			isStandalone: isStandalone(),
			isDismissed: readInstallDismissed(),
		}),
	);

	useEffect(() => {
		client.start();

		return client.stop;
	}, [client]);

	if (isInstallShown) {
		return <OsInstallGuide onDismiss={() => setIsInstallShown(false)} />;
	}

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

const Brand = ({ onHome }: { onHome: () => void }) => (
	<button type="button" className="os-brand" title="Home" onClick={onHome}>
		crew <span>Voice OS</span>
	</button>
);

// Before the tab is ready it still has its way Home: an installed app has no back button.
const BareShell = ({ onHome, children }: { onHome: () => void; children: ReactNode }) => (
	<div className={`os ${useIsSmall() ? 'os-phone' : ''}`}>
		<header className="os-top">
			<Brand onHome={onHome} />
		</header>
		{children}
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
	const { state: config, refresh: refreshKeys } = useOsConfig(client);
	const isSmall = useIsSmall();
	const read = config.status === 'ready' ? config.config : null;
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

	const actions = useMemo<OsActions>(() => {
		const missingKeys = read?.missing ?? [];

		return {
			act,
			toast,
			isSmall,
			missingKeys,
			canTalk: read !== null && canTalk(missingKeys),
			canDictate: read !== null && canDictate(missingKeys),
			refreshKeys,
			isPhoneKey: read?.isPhone ?? false,
		};
	}, [act, toast, isSmall, read, refreshKeys]);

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

	if (config.status !== 'ready' || !overview.isLoaded) {
		return (
			<BareShell onHome={onHome}>
				{config.status === 'error' ? (
					<LoadingCard text={config.message} isError />
				) : (
					<LoadingCard />
				)}
			</BareShell>
		);
	}

	const start = initial ?? SESSIONS;

	return (
		<OverviewContext.Provider value={overview}>
			<OsActionsContext.Provider value={actions}>
				<OsWorkspace config={config.config} start={start}>
					<OsLayout start={start} address={initial} onHome={onHome} toasts={toasts} />
				</OsWorkspace>
			</OsActionsContext.Provider>
		</OverviewContext.Provider>
	);
};

interface OsLayoutProps {
	start: Screen;
	// What the address named when the tab opened: a link or a reload lands on it, even when the
	// session kept another screen.
	address: Screen | null;
	onHome: () => void;
	toasts: Toast[];
}

const OsLayout = ({ start, address, onHome, toasts }: OsLayoutProps) => {
	const { connection, notice, view, voice } = useWorkspace();
	const workspace = useSessionClient();
	const overview = useOverview();
	const crewStatus = useStreamStatus();
	const isCrewDown = crewStatus === 'reconnecting';
	// A card opened beside would end a dictation and drop its words.
	const isDictating = useDictation() !== null;
	const { isSmall, canTalk, toast } = useOsActions();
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
			workspace.runAction(inPlay.id, inPlay.resultId, opening.actionId, { ref: opening.ref });
		}
	}, [connection, view, start, address, roots, workspace]);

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

	// A session started from a card opens once crew lists it: a new one is made before it is listed. Only
	// from where it was started: a developer who went elsewhere meanwhile stays there.
	const mainNow = useRef(main);

	mainNow.current = main;
	const [started, setStarted] = useState<{ ref: string; from: string } | null>(null);
	const isStartedListed = overview.sessions.some((each) => each.ref === started?.ref);

	useEffect(
		() =>
			onStart((outcome) => {
				if (outcome.kind === 'failed') {
					toast(outcome.text, 'needs');
				} else if (mainNow.current) {
					setStarted({ ref: outcome.ref, from: mainNow.current.id });
				}
			}),
		[toast],
	);

	// Asked again as the card reads itself anew: starting changes the list under it, and a click on what
	// it showed before is refused.
	useEffect(() => {
		if (!started || !main) {
			return;
		}

		if (main.id !== started.from) {
			setStarted(null);
		} else if (isStartedListed) {
			workspace.runAction(main.id, main.resultId, openByRefActionOf(started.ref), {
				ref: started.ref,
			});
		}
	}, [started, main?.id, main?.resultId, isStartedListed, workspace]);

	// Needs you sits beside what is open, and its button closes it again.
	const toggleNeeds = () => {
		if (side?.tool === TOOL.needsYou) {
			workspace.close(side.id);
		} else if (main) {
			workspace.runAction(main.id, main.resultId, 'needs');
		} else {
			roots.run(ROOT.needs);
		}
	};

	// The address follows the big card, so a reload or a link lands on it. A phone's link does too: the
	// saved app starts at its own address again, key and all.
	useEffect(() => {
		const path = screenPath(main ? screenOfPane(main) : null);

		if (
			(location.pathname.startsWith('/os') || isPhonePath(location.pathname)) &&
			location.pathname !== path
		) {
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
			workspace.focus(target);
		}
	}, [workspace, target]);

	// A phone's own back (Android's gesture, Safari's edge swipe) is Back.
	usePhoneHistory(isSmall && target ? 1 : 0, back, () =>
		history.replaceState(
			history.state,
			'',
			screenPath(mainNow.current ? screenOfPane(mainNow.current) : null),
		),
	);

	const pendingLabel = view?.pendingLabel ?? null;
	const isOnSettings = main?.tool === TOOL.settings;

	// ⌘Z (Ctrl+Z) undoes a step, unless the developer is undoing their own typing or dictating (the
	// step back would end the dictation); Esc cancels a confirmation, else closes the card beside.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && !event.defaultPrevented && pendingLabel) {
				event.preventDefault();
				workspace.confirm('no');

				return;
			}

			if (isTyping(event.target)) {
				return;
			}

			if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
				event.preventDefault();

				if (!isDictating) {
					workspace.undo();
				}
			} else if (event.key === 'Escape' && !event.defaultPrevented && side) {
				workspace.close(side.id);
			}
		};

		window.addEventListener('keydown', onKey);

		return () => window.removeEventListener('keydown', onKey);
	}, [workspace, side, pendingLabel, isDictating]);

	// A confirmation takes the keyboard: Enter on its Cancel, Esc cancels it too.
	useEffect(() => {
		if (pendingLabel) {
			confirmRef.current?.querySelector<HTMLButtonElement>('button.os-confirm-no')?.focus();
		}
	}, [pendingLabel]);

	return (
		<div
			className={`os ${isSmall ? 'os-phone' : ''}`}
			data-side={side?.tool ?? ''}
			data-talk={canTalk ? 'on' : 'off'}
		>
			<header className="os-top">
				{/* The phone's own back is Back (usePhoneHistory): its bar is the wordmark alone. */}
				<Brand onHome={onHome} />
				{!hasRail && <ListButtons className="os-top-lists" isDisabled={isCrewDown} />}
				<span className="os-grow" />
				{needs.length > 0 && (
					<button
						type="button"
						className="btn needs sm"
						aria-label={`${countOf(needs.length, 'needs', 'need')} you`}
						aria-pressed={side?.tool === TOOL.needsYou}
						disabled={isDictating && side?.tool !== TOOL.needsYou}
						onClick={toggleNeeds}
					>
						<span className="dot needs" />
						{isSmall ? needs.length : `${countOf(needs.length, 'needs', 'need')} you`}
					</button>
				)}
				{!isSmall && (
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
				{/* On Settings it goes back to what was open, as it came. */}
				<button
					type="button"
					className="os-gear"
					aria-label="Settings"
					aria-current={isOnSettings ? 'page' : undefined}
					disabled={isDictating || (isOnSettings ? !target : !roots.has(ROOT.settings))}
					onClick={() => (isOnSettings ? back() : roots.run(ROOT.settings))}
				>
					<GearIcon size={18} />
				</button>
			</header>
			<ConnectionLine connection={connection} notice={notice} isSlow={isSlow} />
			{blockedVoice ? (
				// Voice that started by itself and never got the mic: a tap is what the browser waits for.
				<div className="os-conn crit os-voice-hint" role="alert">
					<span className="dot needs" /> <strong>Tap the mic to start voice</strong>
					{blockedVoice.message && <span className="c-dim">{blockedVoice.message}</span>}
				</div>
			) : (
				voice.status === 'error' && (
					<div className="os-conn crit" role="alert">
						<span className="dot needs" /> {voice.message || 'Voice could not start.'}
						{voice.cause === 'key' && (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => roots.run(ROOT.voiceKeys)}
							>
								Open the voice keys
							</button>
						)}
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
					<button type="button" className="btn sm primary" onClick={() => workspace.confirm('yes')}>
						Yes
					</button>
					<button
						type="button"
						className="btn sm ghost os-confirm-no"
						onClick={() => workspace.confirm('no')}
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
