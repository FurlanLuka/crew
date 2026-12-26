// Chat: a workspace of cards drawn in the tab's own layout. The group in play is the
// big card (its main pane) and the card beside it (its side pane); parked groups are the rail's text entries
// on the left. Back goes to the newest of them; ⌘Z and a toast's Undo undo. A click and words said
// take the same path: crew's server picks the tool (src/os), and the browser runs it against the chat
// API (client.ts). The voice keys are optional: without them there
// is no talking to it, and everything else works.
import { useDictation, useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '../components/Card.js';
import { countOf } from '../count.js';
import { canDictate, canTalk } from '../../shared/voice-keys.js';
import { GearIcon } from '../components/GearIcon.js';
import { isPhonePath, shouldShowInstall } from '../phone.js';
import { FirstRun } from '../first-run/FirstRun.js';
import { useIsSmall } from '../small-screen.js';
import { usePhoneHistory } from '../use-phone-history.js';
import { type ApiRequest, describeRefusal } from './adapt.js';
import { type ActResult, createOsClient, type OsClient } from './client.js';
import { backTarget, followCentre } from './back-stack.js';
import { ConnectionLine } from './ConnectionLine.js';
import { addressRootRef, OsWorkspace } from './OsWorkspace.js';
import { HistoryRail, hasRailEntries, isCrewGroup, ListButtons } from './HistoryRail.js';
import { LoadingCard } from './LoadingCard.js';
import { MachineNoticeLine } from './MachineNoticeLine.js';
import { CREW_SCREEN, type Screen, screenPath } from './nav.js';
import { listRunningAgents } from './agents.js';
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
import { screenOfPane } from './tools/screens.js';
import { describeUsageShort } from './status.js';
import { useAutoVoice } from './use-auto-voice.js';
import { useOpenStarted } from './use-open-started.js';
import { isStandalone, readInstallDismissed } from './use-install.js';
import { useOsConfig } from './use-os-config.js';
import { useRootChip } from './use-root-chip.js';
import { OsClientContext, useResource, useStreamStatus, useOsClient } from './use-os.js';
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
	// The screen the address names; null opens on Crew.
	screen: Screen | null;
}

export const OsTab = ({ screen }: OsTabProps) => {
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
			<OsShell initial={screen} />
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

const WORDMARK = (
	<>
		crew <span>Chat</span>
	</>
);

// Before the tab is ready: its bar alone, with nothing to press yet.
const BareShell = ({ children }: { children: ReactNode }) => (
	<div className={`os ${useIsSmall() ? 'os-phone' : ''}`}>
		<header className="os-top">
			<span className="os-brand">{WORDMARK}</span>
		</header>
		{children}
	</div>
);

interface OsShellProps {
	initial: Screen | null;
}

const OsShell = ({ initial }: OsShellProps) => {
	const client = useOsClient();
	const status = useStreamStatus();
	const overview = useOverviewData();
	const { state: config, isOutdated, refresh: refreshKeys } = useOsConfig(client);
	const isSmall = useIsSmall();
	// Left here, whether or not crew's server could keep it: the first run never holds Chat back.
	const [isPastFirstRun, setIsPastFirstRun] = useState(false);
	const read = config.status === 'ready' ? config.config : null;

	// Back after a drop: crew may have restarted on a new build.
	useEffect(() => {
		if (status === 'open') {
			refreshKeys();
		}
	}, [status, refreshKeys]);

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
			serverVersion: read?.version ?? null,
			isOutdated,
		};
	}, [act, toast, isSmall, read, isOutdated, refreshKeys]);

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
			<BareShell>
				{config.status === 'error' ? (
					<LoadingCard text={config.message} isError />
				) : (
					<LoadingCard />
				)}
			</BareShell>
		);
	}

	if (!config.config.isOnboarded && !isPastFirstRun) {
		return (
			<OsActionsContext.Provider value={actions}>
				<FirstRun
					onDone={() => {
						setIsPastFirstRun(true);
						refreshKeys();
					}}
				/>
			</OsActionsContext.Provider>
		);
	}

	const start = initial ?? CREW_SCREEN;

	return (
		<OverviewContext.Provider value={overview}>
			<OsActionsContext.Provider value={actions}>
				<OsWorkspace config={config.config} start={start}>
					<OsLayout start={start} address={initial} toasts={toasts} />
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
	toasts: Toast[];
}

const OsLayout = ({ start, address, toasts }: OsLayoutProps) => {
	const { connection, notice, view, voice } = useWorkspace();
	const workspace = useSessionClient();
	const overview = useOverview();
	const crewStatus = useStreamStatus();
	const isCrewDown = crewStatus === 'reconnecting';
	// A card opened beside would end a dictation and drop its words.
	const isDictating = useDictation() !== null;
	const { isSmall, canTalk } = useOsActions();
	const confirmRef = useRef<HTMLDivElement>(null);
	const needs = useMemo(() => listNeeds(overview), [overview]);
	const agentCount = useMemo(() => listRunningAgents(overview).length, [overview]);
	const isSlow = useIsLate(connection === 'connecting', SLOW_CONNECT_MS);
	const [centre, ...parked] = view?.groups ?? [];
	// No rail while Crew is alone: the big card takes the width, the lists sit in the top bar.
	const hasRail = hasRailEntries({ centre, parked, isSmall });
	const isOnCrew = centre !== undefined && isCrewGroup(centre);
	const main = centre?.panes[0];
	const side = centre?.panes[1];
	const hasStarted = useRef(false);
	const roots = useRootChip();
	const blockedVoice = useAutoVoice();
	const usage = describeUsageShort(useResource({ kind: 'status' })?.data?.usage);

	// A fresh workspace opens where it starts: the address, else Crew. A kept one opens on the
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

	useOpenStarted(main);

	// Needs you and the running agents sit beside what is open, and their buttons close them again. Each
	// pane's action has its root's id.
	const toggleBeside = (tool: string, id: typeof ROOT.needs | typeof ROOT.agents) => {
		if (side?.tool === tool) {
			workspace.close(side.id);
		} else if (main) {
			workspace.runAction(main.id, main.resultId, id);
		} else {
			roots.run(id);
		}
	};

	const isShowingAgents = side?.tool === TOOL.agents;

	// The address follows the big card, so a reload or a link lands on it. A phone's link does too: the
	// saved app starts at its own address again, key and all.
	useEffect(() => {
		const path = screenPath(main ? screenOfPane(main) : null);

		if (
			(location.pathname.startsWith('/chat') || isPhonePath(location.pathname)) &&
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
	const mainNow = useRef(main);

	mainNow.current = main;
	usePhoneHistory(isSmall && target ? 1 : 0, back, () =>
		history.replaceState(
			history.state,
			'',
			screenPath(mainNow.current ? screenOfPane(mainNow.current) : null),
		),
	);

	const pendingLabel = view?.pendingLabel ?? null;
	const isOnSettings = main?.tool === TOOL.settings;

	const toggleSettings = () => {
		if (isOnSettings && target) {
			back();
		} else {
			roots.run(isOnSettings ? ROOT.sessions : ROOT.settings);
		}
	};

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
				<button
					type="button"
					className="os-brand"
					title="Open Crew"
					disabled={isDictating}
					onClick={() => roots.run(ROOT.crew)}
				>
					{WORDMARK}
				</button>
				{!hasRail && <ListButtons className="os-top-lists" isDisabled={isCrewDown} />}
				<span className="os-grow" />
				{usage && !isSmall && (
					<span
						className="os-usage"
						title="This Mac's Claude usage: this week, and the 5-hour window"
					>
						{usage}
					</span>
				)}
				{/* A small bar has no room for a button that has nothing to count. */}
				{(!isSmall || agentCount > 0 || isShowingAgents) && (
					<button
						type="button"
						className="btn ghost sm os-agents"
						aria-label={agentCount > 0 ? `${countOf(agentCount, 'agent')} running` : 'Agents'}
						aria-pressed={isShowingAgents}
						disabled={isDictating && !isShowingAgents}
						onClick={() => toggleBeside(TOOL.agents, ROOT.agents)}
					>
						{agentCount > 0 && <span className="dot running" />}
						{isSmall ? agentCount : agentCount > 0 ? countOf(agentCount, 'agent') : 'Agents'}
					</button>
				)}
				{needs.length > 0 && (
					<button
						type="button"
						className="btn needs sm"
						aria-label={`${countOf(needs.length, 'needs', 'need')} you`}
						aria-pressed={side?.tool === TOOL.needsYou}
						disabled={isDictating && side?.tool !== TOOL.needsYou}
						onClick={() => toggleBeside(TOOL.needsYou, ROOT.needs)}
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
				{/* On Settings it goes back to what was open, as it came; with nothing behind it, to the sessions. */}
				<button
					type="button"
					className="os-gear"
					aria-label="Settings"
					aria-current={isOnSettings ? 'page' : undefined}
					disabled={isDictating || !(isOnSettings || roots.has(ROOT.settings))}
					onClick={toggleSettings}
				>
					<GearIcon size={18} />
				</button>
			</header>
			<ConnectionLine connection={connection} notice={notice} isSlow={isSlow} />
			<MachineNoticeLine />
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
				{hasRail && <HistoryRail isOnCrew={isOnCrew} parked={parked} isOffline={isCrewDown} />}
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
