// Chat: a workspace of cards drawn in the tab's own layout. The group in play is the
// big card (its main pane) and the card beside it (its side pane); the sidebar on the left lists
// the active sessions. Back goes to the newest group parked behind it; ⌘Z and a toast's Undo undo. A
// click and words said take the same path: crew's server picks the tool (src/os), and the browser runs it against the chat
// API (client.ts). The voice keys are optional: without them there
// is no talking to it, and everything else works.
import type { WorkspaceView } from '../../shared/os-protocol.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { canDictate, canTalk } from '../../shared/voice-keys.js';
import { Card } from '../components/Card.js';
import { GetReady } from '../first-run/GetReady.js';
import { SetupRow } from '../first-run/SetupRow.js';
import { type FirstRun, useFirstRun } from '../first-run/use-first-run.js';
import { useSetup } from '../first-run/use-setup.js';
import { isPhonePath, shouldShowInstall } from '../phone.js';
import { readWish } from '../push/notifications.js';
import { useNotificationUpkeep } from '../push/use-notifications.js';
import { SHORT_SCREEN, TIGHT_SCREEN, useIsSmall, useMediaQuery } from '../small-screen.js';
import { type ApiRequest, describeRefusal } from './adapt.js';
import { BareBar, BareShell } from './BareShell.js';
import { type ActResult, createOsClient, type OsClient } from './client.js';
import { ConfirmBar } from './ConfirmBar.js';
import { ConnectionLine } from './ConnectionLine.js';
import { LoadingCard } from './LoadingCard.js';
import { MachineNoticeLine } from './MachineNoticeLine.js';
import { CREW_SCREEN, HOME_SCREEN, type Screen } from './nav.js';
import { onBlockedPage } from './open-page.js';
import {
	type OsActions,
	OsActionsContext,
	OverviewContext,
	SetupContext,
	useOsActions,
} from './os-context.js';
import { OsInstallGuide } from './OsInstallGuide.js';
import { OsToasts } from './OsToasts.js';
import { OsTopBar } from './OsTopBar.js';
import { OsWorkspace } from './OsWorkspace.js';
import { PaneView } from './PaneView.js';
import { SessionRail } from './SessionRail.js';
import { screenOfPane } from './tools/screens.js';
import { useAddress } from './use-address.js';
import { useBack } from './use-back.js';
import { isStandalone, readInstallDismissed } from './use-install.js';
import { useCloseRemoved, withoutRemoved } from './use-close-removed.js';
import { useIsLate } from './use-is-late.js';
import { useOpenStarted } from './use-open-started.js';
import { useOpening } from './use-opening.js';
import { useKeptDrafts } from './use-kept-drafts.js';
import { useOsConfig } from './use-os-config.js';
import { OsClientContext, useOsClient, useStreamStatus } from './use-os.js';
import { useOverviewData } from './use-overview.js';
import { type Toast, useToasts } from './use-toasts.js';
import { VoiceAlert } from './VoiceAlert.js';
import { useDictation, useSessionClient, useWorkspace } from './workspace/use-workspace.js';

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
	// The screen the address names; null opens on Home.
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

const isTyping = (target: EventTarget | null): boolean =>
	target instanceof HTMLElement &&
	(target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);

interface OsShellProps {
	initial: Screen | null;
}

const OsShell = ({ initial }: OsShellProps) => {
	const client = useOsClient();
	const status = useStreamStatus();
	const overview = useOverviewData();
	const { state: config, isOutdated, refresh: refreshKeys } = useOsConfig(client);
	const isSmall = useIsSmall();
	const read = config.status === 'ready' ? config.config : null;
	// Not before its data is there: a page still loading has not shown Chat.
	const firstRun = useFirstRun(overview.isLoaded ? read : null);

	// Back after a drop: crew may have restarted on a new build.
	useEffect(() => {
		if (status === 'open') {
			refreshKeys();
		}
	}, [status, refreshKeys]);

	useNotificationUpkeep(read?.isPhone ?? false);
	useKeptDrafts(read?.isPhone ?? false);

	const { toasts, toast } = useToasts();

	useEffect(
		() =>
			onBlockedPage(({ name, url }) =>
				toast(`Your browser blocked ${name}'s page.`, 'needs', { label: 'Open', url }),
			),
		[toast],
	);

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
			startSetup: read?.isPhone === false ? firstRun.restart : null,
			serverVersion: read?.version ?? null,
			isOutdated,
		};
	}, [act, toast, isSmall, read, isOutdated, refreshKeys, firstRun.restart]);

	if (status === 'unauthorized') {
		// A phone revoked since: it has no terminal, and a notification still on it opens this.
		// An app saved on a computer, where fingers are not the first pointer, does have one.
		const isTouchApp = isStandalone() && matchMedia('(pointer: coarse)').matches;

		if (isTouchApp || readWish() !== null) {
			return (
				<Card title="This phone is signed out of crew">
					<p>On the computer, make a new code in Settings → Phone and tablet, and open it here.</p>
				</Card>
			);
		}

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

	if (firstRun.phase === 'new') {
		return (
			<OsActionsContext.Provider value={actions}>
				<GetReady onNext={firstRun.begin} onSkip={firstRun.leave} />
			</OsActionsContext.Provider>
		);
	}

	const isSettingUp = firstRun.phase === 'underway';
	// The first project is set up with Crew, whatever the address names; left, it lands on Home.
	const address = isSettingUp ? CREW_SCREEN : firstRun.hasPressed ? HOME_SCREEN : initial;

	return (
		<OverviewContext.Provider value={overview}>
			<OsActionsContext.Provider value={actions}>
				<OsWorkspace config={config.config} start={address ?? HOME_SCREEN}>
					<OsLayout address={address} toasts={toasts} firstRun={firstRun} />
				</OsWorkspace>
			</OsActionsContext.Provider>
		</OverviewContext.Provider>
	);
};

interface OsLayoutProps {
	// What the address named when the tab opened: a link or a reload lands on it, even when the
	// session kept another screen. null: Home, unless a screen was kept.
	address: Screen | null;
	toasts: Toast[];
	firstRun: FirstRun;
}

const NO_GROUPS: WorkspaceView['groups'] = [];

const OsLayout = ({ address, toasts, firstRun }: OsLayoutProps) => {
	const { connection, notice, view } = useWorkspace();
	const workspace = useSessionClient();
	const isCrewDown = useStreamStatus() === 'reconnecting';
	// A card opened beside would end a dictation and drop its words.
	const isDictating = useDictation() !== null;
	const { isSmall, canTalk } = useOsActions();
	const isSlow = useIsLate(connection === 'connecting', SLOW_CONNECT_MS);
	const centre = view?.groups[0];
	const removed = useCloseRemoved(view?.groups ?? NO_GROUPS);
	const main = centre?.panes[0];
	const side = centre?.panes[1];
	const setup = useSetup({ firstRun, main });
	const isMainHome = main !== undefined && screenOfPane(main)?.kind === 'home';
	const isMainRemoved = centre !== undefined && withoutRemoved([centre], removed).length === 0;
	const mainId = main?.id;
	const card = useMemo(
		() =>
			mainId === undefined ? null : { id: mainId, isHome: isMainHome, isRemoved: isMainRemoved },
		[mainId, isMainHome, isMainRemoved],
	);
	const isShort = useMediaQuery(SHORT_SCREEN);
	const isTight = useMediaQuery(TIGHT_SCREEN);
	// Always there but while a first project is set up and where there is no room: on a phone's Home, which
	// lists what matters itself, on a phone held sideways, and beside a side card on a tablet. The lists
	// sit in the top bar then.
	const hasRoom = isSmall
		? !isShort && !isMainHome && main !== undefined
		: !(isTight && side !== undefined);
	const hasRail = !setup.info.isOn && hasRoom;
	const pendingLabel = view?.pendingLabel ?? null;

	useOpening({
		main,
		address: useAddress(address, view ? card : undefined),
		isSettingUp: setup.info.isOn,
	});
	useOpenStarted(main);

	const { target, back } = useBack({ centre, main });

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

	return (
		<SetupContext.Provider value={setup.info}>
			<div
				className={`os ${isSmall ? 'os-phone' : ''}`}
				data-side={side?.tool ?? ''}
				data-talk={canTalk ? 'on' : 'off'}
			>
				{setup.info.isOn ? (
					<BareBar />
				) : (
					<OsTopBar
						main={main}
						side={side}
						hasLists={!hasRail}
						isOffline={isCrewDown}
						canGoBack={target !== null}
						onBack={back}
					/>
				)}
				<ConnectionLine connection={connection} notice={notice} isSlow={isSlow} />
				<MachineNoticeLine />
				<VoiceAlert />
				{pendingLabel && <ConfirmBar label={pendingLabel} />}
				<div className="os-body" data-rail={hasRail ? 'on' : 'off'}>
					{setup.row && <SetupRow {...setup.row} />}
					<div className="os-cards">
						{hasRail && <SessionRail main={main} isOffline={isCrewDown} />}
						{main ? (
							<PaneView key={main.id} pane={main} isMain side={side ?? null} />
						) : (
							<LoadingCard text={connection === 'open' ? 'Opening…' : 'Connecting…'} />
						)}
						{side && main && <PaneView key={side.id} pane={side} isMain={false} side={null} />}
					</div>
				</div>
				<OsToasts toasts={toasts} />
			</div>
		</SetupContext.Provider>
	);
};
