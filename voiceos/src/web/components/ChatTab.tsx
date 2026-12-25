// Chat, the workhorse: the docked top bar, one view (Home, a session, a machine's page,
// Settings), the docked bar and the New session dialog. The view is the server's (every tab
// shows the same); the URL follows it.
import type { Half } from '../home/prefs.js';
import { useEffect, useRef, useState } from 'react';
import { readOpenGroup } from '../../shared/groups.js';
import { isTaskRef, LOCAL_MACHINE } from '../../shared/machine-ref.js';
import type { ClientMessage, State } from '../../shared/protocol.js';
import { isInDialog } from '../in-dialog.js';
import type { Dispatch } from '../types.js';
import type { ConnectionStatus, DictationFeed } from '../use-connection.js';
import { IS_PHONE, IS_PHONE_LINK, shouldShowInstall } from '../phone.js';
import { readDictationScreen } from '../dictation.js';
import { useDictation } from '../use-dictation.js';
import { useDraft } from '../use-drafts.js';
import { readParentView } from '../workstream.js';
import { Activate } from './Activate.js';
import { ActiveView } from './ActiveView.js';
import { BottomBar } from './BottomBar.js';
import { ConnectionBanner } from './ConnectionBanner.js';
import { Cockpit } from './Cockpit.js';
import { MachineNotice } from './MachineNotice.js';
import { NewSessionDialog } from './NewSessionDialog.js';
import { isStandalone, readInstallDismissed } from './phone/InstallGuide.js';
import { PhoneChat } from './phone/PhoneChat.js';
import { Settings } from './Settings.js';
import { TopBar } from './TopBar.js';

// How long a New session line stays in the notices.
const NEW_SESSION_LINE_MS = 5000;

interface ChatTabProps {
	state: State;
	isConnected: boolean;
	connectionStatus: ConnectionStatus;
	send: (message: ClientMessage) => void;
	sendBinary: (chunk: ArrayBuffer) => void;
	dictationFeed: DictationFeed;
	onHome: () => void;
	// Straight to another tab: the phone's Home has a button for each.
	onPick: (half: Half) => void;
	onSetUp: (machine: string) => void;
	// Set up's New workstream page.
	onNewWorkstream: () => void;
}

// "Dictation needs a Soniox key": its ✕ holds for the tab, through a reconnect and the reload a
// server restart brings; Settings keeps the way to the key.
const KEY_NOTICE_DISMISSED_KEY = 'voiceos.keyNoticeDismissed';

const readKeyNoticeDismissed = (): boolean => {
	try {
		return sessionStorage.getItem(KEY_NOTICE_DISMISSED_KEY) === '1';
	} catch {
		return false;
	}
};

const writeKeyNoticeDismissed = (): void => {
	try {
		sessionStorage.setItem(KEY_NOTICE_DISMISSED_KEY, '1');
	} catch {
		// Private mode or blocked storage: the notice comes back on the next load.
	}
};

export const ChatTab = ({
	state,
	isConnected,
	connectionStatus,
	send,
	sendBinary,
	dictationFeed,
	onHome,
	onPick,
	onSetUp,
	onNewWorkstream,
}: ChatTabProps) => {
	// The New session dialog: the machine it opens on, or null while it is closed.
	const [newSessionOn, setNewSessionOn] = useState<string | null>(null);
	// What the last one left: "Started research on Build box.", for a moment.
	const [newSessionLine, setNewSessionLine] = useState<string | null>(null);
	const newSessionOpener = useRef<HTMLElement | null>(null);

	// "Started research on Build box." is news for a moment, then the tab up top says the rest.
	useEffect(() => {
		if (!newSessionLine) {
			return;
		}

		const timer = setTimeout(() => setNewSessionLine(null), NEW_SESSION_LINE_MS);

		return () => clearTimeout(timer);
	}, [newSessionLine]);
	const [isKeyNoticeDismissed, setIsKeyNoticeDismissed] = useState(readKeyNoticeDismissed);
	// The install guide comes first on a phone's link in the browser.
	const [isInstallShown, setIsInstallShown] = useState(() =>
		shouldShowInstall({
			isPhoneLink: IS_PHONE_LINK,
			isStandalone: isStandalone(),
			isDismissed: readInstallDismissed(),
		}),
	);
	const stateRef = useRef(state);
	stateRef.current = state;
	const dispatch: Dispatch = (action) => send({ type: 'action', action });
	const screen = readDictationScreen(state.view);
	const box = useDraft(screen);
	const dictation = useDictation({
		state,
		screen,
		isConnected,
		feed: dictationFeed,
		send,
		sendBinary,
	});

	const dictationRef = useRef(dictation);
	dictationRef.current = dictation;

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			const isInField =
				event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;

			// A dialog's own Esc closes the dialog only, and a menu's closes the menu.
			if (event.key === 'Escape' && !isInField && !isInDialog(event) && !event.defaultPrevented) {
				// Going up a level would cancel the dictation and lose its words without a word: Esc is
				// its Discard instead (armed first once words were heard), and does nothing after Done
				// while the final words are on their way.
				if (dictationRef.current.isDictating) {
					dictationRef.current.discard();

					return;
				}

				if (dictationRef.current.isSettling) {
					return;
				}

				// An open group the bar shows closes first: it is the level the bar is on. Then up one
				// level: a task → its main session, a session → Home (or the machine's page it came from).
				send({
					type: 'action',
					action: readOpenGroup(stateRef.current)
						? { type: 'open_group', id: null }
						: { type: 'switch_view', view: readParentView(stateRef.current) },
				});
			}
		};

		window.addEventListener('keydown', handleKeyDown);

		return () => window.removeEventListener('keydown', handleKeyDown);
	}, [send]);

	const { view } = state;
	const session = view.kind === 'session' ? state.sessions[view.ref] : undefined;

	// From the top bar or Home: the machine on screen, else this Mac.
	const openNewSession = (machine?: string) => {
		// Focus goes back where it was once the dialog closes; a menu item that opened it is gone by then.
		const opener = document.activeElement;
		newSessionOpener.current =
			opener instanceof HTMLElement && !opener.closest('[role="menu"]')
				? opener
				: document.querySelector<HTMLElement>('.vo-new');
		setNewSessionLine(null);
		setNewSessionOn(
			machine ?? (view.kind === 'activate' ? view.machine : undefined) ?? LOCAL_MACHINE,
		);
	};

	const notices = (
		<div className="vo-notices">
			<ConnectionBanner status={connectionStatus} isInline />
			<MachineNotice state={state} dispatch={dispatch} />
			{newSessionLine && (
				<div className="vo-notice" role="status">
					{newSessionLine}
				</div>
			)}
			{/* A phone says it on its bar, with where this phone keeps the switch. */}
			{dictation.micStatus === 'denied' && !IS_PHONE && (
				<div className="vo-notice">
					Microphone blocked. Allow it in the browser's site settings, or type below.
				</div>
			)}
			{!dictation.isAvailable && !isKeyNoticeDismissed && view.kind !== 'settings' && (
				<div className="vo-notice" role="status">
					Dictation needs a Soniox key.{' '}
					<button
						type="button"
						className="linkish"
						onClick={() => dispatch({ type: 'switch_view', view: { kind: 'settings' } })}
					>
						Add it in Settings
					</button>{' '}
					· Typing works without it.{' '}
					<button
						type="button"
						className="linkish"
						aria-label="Dismiss"
						onClick={() => {
							writeKeyNoticeDismissed();
							setIsKeyNoticeDismissed(true);
						}}
					>
						✕
					</button>
				</div>
			)}
		</div>
	);

	const dialogs = (
		<>
			{newSessionOn !== null && (
				<NewSessionDialog
					state={state}
					machine={newSessionOn}
					dispatch={dispatch}
					onClose={(line) => {
						setNewSessionOn(null);
						setNewSessionLine(line || null);
						newSessionOpener.current?.focus();
					}}
				/>
			)}
		</>
	);

	if (IS_PHONE) {
		return (
			<>
				<PhoneChat
					state={state}
					dispatch={dispatch}
					send={send}
					dictation={dictation}
					box={box}
					notices={notices}
					isInstallShown={isInstallShown}
					onInstallDismissed={() => setIsInstallShown(false)}
					onNewSession={openNewSession}
					onSetUp={onSetUp}
					onPick={onPick}
				/>
				{dialogs}
			</>
		);
	}

	return (
		<div className={`vo ${session && isTaskRef(session.ref) ? 'is-task' : ''}`}>
			<TopBar
				state={state}
				dispatch={dispatch}
				onHome={onHome}
				onNewSession={() => openNewSession()}
			/>
			<main className={`vo-main ${session ? 'in-session' : ''}`}>
				{notices}
				{session ? (
					<Cockpit key={session.ref} session={session} state={state} dispatch={dispatch} />
				) : view.kind === 'activate' ? (
					<Activate
						key={view.machine ?? 'all'}
						state={state}
						dispatch={dispatch}
						{...(view.machine ? { machine: view.machine } : {})}
						onNewSession={openNewSession}
						onSetUpMachine={onSetUp}
					/>
				) : view.kind === 'settings' ? (
					<Settings
						state={state}
						dispatch={dispatch}
						onSetUpMachine={(machine) => onSetUp(machine)}
					/>
				) : (
					<ActiveView state={state} dispatch={dispatch} onNewWorkstream={onNewWorkstream} />
				)}
			</main>
			<BottomBar state={state} dictation={dictation} box={box} send={send} />
			{dialogs}
		</div>
	);
};
