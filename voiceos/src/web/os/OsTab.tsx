// The Voice OS tab: a generative-ui workspace drawn in the tab's own layout. The group in play is the
// big card (its main pane) and the card beside it (its side pane); parked groups are the miniatures
// on the left; Back and ⌘Z undo. A click, a line typed in the top bar and words said all take the
// same path: the session server picks the tool, and the browser runs it against the chat API
// (client.ts), never the page's State or WebSocket. Without the generative-ui key the tab says how
// to set one; Chat stays the tab that works without it.
import { type PaneContent, usePane as useToolPane } from '@furlanluka/gen-ui-react/use-pane';
import { createWorkspace } from '@furlanluka/gen-ui-react/create-workspace';
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { WorkspaceProvider } from '@furlanluka/gen-ui-react/WorkspaceProvider';
import type { ViewPane } from '@furlanluka/gen-ui-workspace/protocol';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ApiGenuiConfig, genuiConfigSchema } from '../../api/schema.js';
import { Card } from '../components/Card.js';
import { countOf } from '../count.js';
import { IS_PHONE } from '../phone.js';
import { usePhoneHistory } from '../use-phone-history.js';
import { type ApiRequest, describeRefusal } from './adapt.js';
import { type ActResult, createOsClient, type OsClient } from './client.js';
import { HistoryRail } from './HistoryRail.js';
import type { Tone } from './look.js';
import { type Screen, screenPath } from './nav.js';
import { listNeeds } from './needs.js';
import {
	type OsActions,
	OsActionsContext,
	type Overview,
	OverviewContext,
	PaneContext,
	type PaneActions,
	useOverview,
} from './os-context.js';
import { ROOT, rootOfScreen, rootsFor, TOOLS } from './tools/registry.js';
import { screenOfPane } from './tools/screens.js';
import { OsClientContext, useConnectionStatus, useOsClient, useResource } from './use-os.js';
import { VoiceButton } from './VoiceButton.js';

const TOAST_MS = 4_000;
// A first connect slower than this is said: crew's server, or the session server, is likely down.
const SLOW_CONNECT_MS = 1_200;
// One workspace per browser for this tab: the session server keeps it across reloads.
const STORAGE_KEY = 'voiceos.os.genui';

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

type GenuiState =
	| { status: 'loading' }
	| { status: 'off' }
	| { status: 'error'; message: string }
	| { status: 'ready'; config: ApiGenuiConfig };

// Where the session server is and the browser key, from crew's own API (the page's sign-in).
const useGenuiConfig = (client: OsClient): GenuiState => {
	const [state, setState] = useState<GenuiState>({ status: 'loading' });

	useEffect(() => {
		let isAlive = true;

		client.read('/genui', genuiConfigSchema).then(
			(config) => isAlive && setState({ status: 'ready', config }),
			(error: unknown) => {
				if (!isAlive) {
					return;
				}

				const code = (error as { code?: string }).code;

				setState(
					code === 'GENUI_OFF'
						? { status: 'off' }
						: {
								status: 'error',
								// A read that never reached crew's server has no code of its own.
								message:
									code === undefined
										? "Can't reach crew's server. Run crew in a terminal."
										: error instanceof Error
											? error.message
											: 'not read',
							},
				);
			},
		);

		return () => {
			isAlive = false;
		};
	}, [client]);

	return state;
};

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

// The tab's own toasts: what the message box and the chips sent outside generative-ui.
const useToasts = () => {
	const [toasts, setToasts] = useState<Toast[]>([]);
	const toastId = useRef(0);
	const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

	const toast = useCallback((text: string, tone: Tone = 'off') => {
		toastId.current += 1;
		const id = toastId.current;

		setToasts((current) => [...current.slice(-3), { id, text, tone }]);
		const timer = setTimeout(() => {
			timers.current.delete(timer);
			setToasts((current) => current.filter((each) => each.id !== id));
		}, TOAST_MS);

		timers.current.add(timer);
	}, []);

	useEffect(() => {
		const held = timers.current;

		return () => {
			for (const timer of held) {
				clearTimeout(timer);
			}
		};
	}, []);

	return { toasts, toast };
};

interface OsShellProps {
	initial: Screen | null;
	onHome: () => void;
}

const OsShell = ({ initial, onHome }: OsShellProps) => {
	const client = useOsClient();
	const status = useConnectionStatus();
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
		return (
			<div className="os os-nokey">
				<Card title="Voice OS needs its generative-ui key">
					<p>
						This tab runs through a generative-ui session server. Set its browser key on this Mac,
						then reload:
					</p>
					<pre>
						<code>pbpaste | crew server keys set genui</code>
					</pre>
					<p className="c-dim">
						Or add it in Settings → Keys. Chat works without it. With{' '}
						<code>crew server keys set genui-announce</code> too, this tab also hears what your
						sessions finish.
					</p>
				</Card>
			</div>
		);
	}

	if (genui.status !== 'ready') {
		return (
			<div className="os">
				<section
					className="os-card os-main"
					aria-label="Loading"
					aria-busy={genui.status === 'loading'}
				>
					<div
						className={`os-empty ${genui.status === 'error' ? 'c-crit' : ''}`}
						role={genui.status === 'error' ? 'alert' : 'status'}
					>
						{genui.status === 'error' ? genui.message : 'Loading…'}
					</div>
				</section>
			</div>
		);
	}

	return (
		<OverviewContext.Provider value={overview}>
			<OsActionsContext.Provider value={actions}>
				<GenuiWorkspace config={genui.config} initial={initial} onHome={onHome} toasts={toasts} />
			</OsActionsContext.Provider>
		</OverviewContext.Provider>
	);
};

interface GenuiWorkspaceProps {
	config: ApiGenuiConfig;
	initial: Screen | null;
	onHome: () => void;
	toasts: Toast[];
}

const GenuiWorkspace = ({ config, initial, onHome, toasts }: GenuiWorkspaceProps) => {
	const client = useOsClient();
	// Made once per key: the address it opened on adds one root, so a link to a session opens it.
	const workspace = useMemo(
		() =>
			createWorkspace({
				tools: TOOLS,
				roots: rootsFor(initial),
				api: client,
				sessionUrl: config.url,
				token: config.token,
				storageKey: STORAGE_KEY,
			}),
		[client, config.url, config.token],
	);

	useEffect(() => {
		void workspace.client.start();

		// Leaving the tab turns voice off; the session stays on the server for the next visit.
		return () => {
			workspace.client.setVoice(false);
		};
	}, [workspace]);

	return (
		<WorkspaceProvider workspace={workspace}>
			<OsLayout initial={initial} onHome={onHome} toasts={toasts} />
		</WorkspaceProvider>
	);
};

// Voice OS posts news for the tab's session: it is told the id whenever it changes.
const useSessionIdPost = (connection: string) => {
	const genui = useSessionClient();
	const osClient = useOsClient();
	const posted = useRef<string | null>(null);

	useEffect(() => {
		const id = genui.sessionId;

		if (connection === 'open' && id && id !== posted.current) {
			posted.current = id;
			void osClient.act('POST', '/genui/session', { sessionId: id });
		}
	}, [connection, genui, osClient]);
};

interface OsLayoutProps {
	initial: Screen | null;
	onHome: () => void;
	toasts: Toast[];
}

const OsLayout = ({ initial, onHome, toasts }: OsLayoutProps) => {
	const { connection, notice, view, turn, toasts: genuiToasts, voice } = useWorkspace();
	const genui = useSessionClient();
	const overview = useOverview();
	const needs = useMemo(() => listNeeds(overview), [overview]);
	const isSlow = useIsLate(connection === 'connecting', SLOW_CONNECT_MS);
	const [centre, ...parked] = view?.groups ?? [];
	const main = centre?.panes[0];
	const side = centre?.panes[1];
	const canUndo = view?.canUndo ?? false;
	const hasStarted = useRef(false);
	const runRoot = useCallback(
		(id: string) => genui.runSuggestion({ key: `root.${id}`, stamp: null }),
		[genui],
	);

	useSessionIdPost(connection);

	// A fresh workspace opens on the address, else on what needs you, else on every session.
	useEffect(() => {
		if (hasStarted.current || connection !== 'open' || !view || !overview.isLoaded) {
			return;
		}

		hasStarted.current = true;

		if (view.groups.length === 0) {
			runRoot(initial ? rootOfScreen(initial) : needs.length > 0 ? ROOT.needs : ROOT.sessions);
		}
	}, [connection, view, overview.isLoaded, initial, needs.length, runRoot]);

	// The address follows the big card, so a reload or a link lands on it.
	useEffect(() => {
		const path = screenPath(main ? screenOfPane(main) : null);

		if (location.pathname.startsWith('/os') && location.pathname !== path) {
			// The state stays: on a phone it holds the entry the phone's back pops.
			history.replaceState(history.state, '', path);
		}
	}, [main]);

	const back = useCallback(() => {
		genui.undo();
	}, [genui]);

	// A phone's own back (Android's gesture, Safari's edge swipe) undoes a step while there is one.
	const mainNow = useRef(main);

	mainNow.current = main;
	usePhoneHistory(IS_PHONE && canUndo ? 1 : 0, back, () =>
		history.replaceState(
			history.state,
			'',
			screenPath(mainNow.current ? screenOfPane(mainNow.current) : null),
		),
	);

	// ⌘Z (Ctrl+Z) undoes a step, unless the developer is undoing their own typing; Esc closes the card
	// beside.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (isTyping(event.target)) {
				return;
			}

			if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
				event.preventDefault();
				genui.undo();
			} else if (event.key === 'Escape' && !event.defaultPrevented && side) {
				genui.close(side.id);
			}
		};

		window.addEventListener('keydown', onKey);

		return () => window.removeEventListener('keydown', onKey);
	}, [genui, side]);

	const heard = turn.via === 'typed' || turn.via === 'transcript';

	return (
		<div className={`os ${IS_PHONE ? 'os-phone' : ''}`} data-side={side?.tool ?? ''}>
			<header className="os-top">
				{IS_PHONE && canUndo ? (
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
				<AskLine />
				<VoiceButton />
				{needs.length > 0 && (
					<button type="button" className="btn danger sm" onClick={() => runRoot(ROOT.needs)}>
						<span className="dot ask" />
						{countOf(needs.length, 'needs', 'need')} you
					</button>
				)}
				{!IS_PHONE && (
					<button
						type="button"
						className="btn ghost sm os-back"
						disabled={!canUndo}
						aria-keyshortcuts="Meta+Z Control+Z"
						onClick={back}
					>
						← Back <span className="os-kbd">⌘Z</span>
					</button>
				)}
			</header>
			<ConnectionLine connection={connection} notice={notice} isSlow={isSlow} />
			{voice.status === 'error' && (
				<div className="os-conn crit" role="alert">
					<span className="dot needs" /> {voice.message || 'Voice could not start.'}
				</div>
			)}
			{(turn.phase === 'thinking' || (heard && turn.reply)) && (
				<div className="os-turn" role="status" aria-live="polite">
					{turn.heard && <span className="c-dim">“{turn.heard}” · </span>}
					{turn.phase === 'thinking' ? 'Thinking…' : turn.reply}
				</div>
			)}
			{view?.pendingLabel && (
				<div className="os-confirm" role="alertdialog" aria-label="Confirm">
					<span>{view.pendingLabel}</span>
					<button type="button" className="btn sm primary" onClick={() => genui.confirm('yes')}>
						Yes
					</button>
					<button type="button" className="btn sm ghost" onClick={() => genui.confirm('no')}>
						Cancel
					</button>
				</div>
			)}
			<div className="os-body">
				<HistoryRail parked={parked} />
				{main ? (
					<PaneView key={main.id} pane={main} isMain side={side ?? null} />
				) : (
					<section className="os-card os-main" aria-label="Loading" aria-busy="true">
						<div className="os-empty">{connection === 'open' ? 'Opening…' : 'Connecting…'}</div>
					</section>
				)}
				{side && main && <PaneView key={side.id} pane={side} isMain={false} side={null} />}
			</div>
			<div className="os-toasts" role="status">
				{genuiToasts.map((each) => (
					<div key={each.id} className="os-toast">
						<span className={`dot ${each.announce?.priority === 'urgent' ? 'needs' : 'good'}`} />
						<span>{each.text}</span>
						{each.announce?.openLabel && (
							<button
								type="button"
								className="btn sm"
								onClick={() => {
									genui.openAnnounced(each.announce?.announcementId ?? '');
									genui.dismissToast(each.id);
								}}
							>
								Open
							</button>
						)}
						{each.undoable && (
							<button
								type="button"
								className="btn sm ghost"
								onClick={() => {
									genui.undo(each.historyDepth);
									genui.dismissToast(each.id);
								}}
							>
								Undo
							</button>
						)}
					</div>
				))}
				{toasts.map((each) => (
					<div key={each.id} className="os-toast">
						<span className={`dot ${each.tone}`} />
						<span>{each.text}</span>
					</div>
				))}
			</div>
		</div>
	);
};

const CONNECTION_WORDS = {
	reconnecting: 'Reconnecting to the Voice OS session server…',
	replaced: 'Voice OS is open in another tab or device.',
	outdated: 'Voice OS was updated: reload the page.',
} as const;

interface ConnectionLineProps {
	connection: ReturnType<typeof useWorkspace>['connection'];
	notice: string | null;
	isSlow: boolean;
}

const ConnectionLine = ({ connection, notice, isSlow }: ConnectionLineProps) => {
	const genui = useSessionClient();
	const crewStatus = useConnectionStatus();

	// crew's own stream first: without it what the cards show may be old, whatever the session server says.
	if (crewStatus === 'reconnecting') {
		return (
			<div className="os-conn" role="status">
				<span className="dot running" /> Reconnecting to crew's server… what you see may be out of
				date.
			</div>
		);
	}

	if (connection === 'connecting') {
		return isSlow ? (
			<div className="os-conn crit" role="alert">
				<span className="dot needs" /> Can't reach the Voice OS session server yet.
			</div>
		) : null;
	}

	if (connection === 'reconnecting' || connection === 'replaced' || connection === 'outdated') {
		return (
			<div className={`os-conn ${connection === 'reconnecting' ? '' : 'crit'}`} role="status">
				<span className={`dot ${connection === 'reconnecting' ? 'running' : 'needs'}`} />{' '}
				{CONNECTION_WORDS[connection]}
				{connection === 'replaced' && (
					<button type="button" className="btn sm" onClick={() => genui.takeOver()}>
						Use it here
					</button>
				)}
				{connection === 'outdated' && (
					<button type="button" className="btn sm" onClick={() => location.reload()}>
						Reload
					</button>
				)}
			</div>
		);
	}

	if (connection === 'refused' || connection === 'ended') {
		return (
			<div className="os-conn crit" role="alert">
				<span className="dot needs" />{' '}
				{connection === 'refused' ? "Voice OS can't open: " : 'Voice OS was closed: '}
				{notice}
				<button type="button" className="btn sm" onClick={() => void genui.reset()}>
					Try again
				</button>
			</div>
		);
	}

	return null;
};

// The tab's own command line: a request in words, the same path as voice ("open all tasks").
const AskLine = () => {
	const genui = useSessionClient();
	const { connection } = useWorkspace();
	const [text, setText] = useState('');

	const submit = (event: FormEvent) => {
		event.preventDefault();

		// Cleared only once it was sent: while reconnecting, what was typed stays.
		if (text.trim() && genui.say(text.trim())) {
			setText('');
		}
	};

	return (
		<form className="os-ask" onSubmit={submit}>
			<input
				aria-label="Ask Voice OS"
				placeholder={
					IS_PHONE ? 'Ask Voice OS' : 'Ask Voice OS: open all tasks, show the dev servers'
				}
				value={text}
				disabled={connection !== 'open'}
				maxLength={500}
				onChange={(event) => setText(event.target.value)}
			/>
		</form>
	);
};

const paneFallback = (content: PaneContent, pane: ViewPane) =>
	content.status === 'unknown_tool' ? (
		<section className="os-card os-main" aria-label={pane.title}>
			<div className="os-empty c-crit">This page is older than Voice OS: reload it.</div>
		</section>
	) : (
		<section className="os-card os-main" aria-label={pane.title || 'Loading'} aria-busy="true">
			<div className="os-empty">Loading…</div>
		</section>
	);

interface PaneViewProps {
	pane: ViewPane;
	isMain: boolean;
	// The pane beside this main one, if any: its button shows pressed.
	side: ViewPane | null;
}

// One pane: its tool's card, with what it needs to act on itself; a reload that failed is said above
// what it last showed.
const PaneView = ({ pane, isMain, side }: PaneViewProps) => {
	const genui = useSessionClient();
	const content = useToolPane(pane);

	if (content.status !== 'ready') {
		return paneFallback(content, pane);
	}

	const { Component, props } = content;
	const actions: PaneActions = {
		tool: pane.tool,
		run: props.run,
		close: () => genui.close(pane.id),
		side: side?.tool ?? null,
		closeSide: () => {
			if (side) {
				genui.close(side.id);
			}
		},
	};

	return (
		<PaneContext.Provider value={actions}>
			<div
				className={`os-pane ${isMain ? 'is-main' : 'is-side'}`}
				data-tool={pane.tool}
				data-stale={pane.stale || undefined}
			>
				{pane.stale && (
					<div className="os-stale" role="status">
						Couldn't refresh: this shows what it last read.
					</div>
				)}
				<Component {...props} />
			</div>
		</PaneContext.Provider>
	);
};
