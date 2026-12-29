import { randomBytes } from 'node:crypto';
import { LOCAL_MACHINE } from './shared/machine-ref.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMediaFile, sweepMedia } from './sessions/media.js';
import { ATTACHMENTS_KEPT_MS, storeAttachment, sweepAttachments } from './sessions/attachments.js';
import index from './web/index.html';
import { ensureToken, resolvePaths, shouldRecordState } from './config.js';
import { endRun, keepPort, onEnd, readPort } from './hot-reload.js';
import { watchKeys } from './key-watcher.js';
import { CrewAdapter, spawnRunner, startDetached } from './crew/adapter.js';
import { createSetupRunner } from './crew/api.js';
import { toCrewArgv } from './crew/commands.js';
import { listAllowedOrigins } from './gateway/auth.js';
import { startGateway } from './gateway/server.js';
import { createPhones, createTailscaleHostReader } from './gateway/phones.js';
import { attachFileTo } from './gateway/attach.js';
import { configureLog, createLogger } from './log.js';
import { LEGACY_SETUP_REF, SETUP_ORIENTATION, SETUP_REF } from './sessions/setup-session.js';
import { createDebugNote, saveDebugNote } from './memory/debug-notes.js';
import { persistActive } from './memory/active.js';
import { persistNames } from './memory/names.js';
import { persistColors } from './memory/colors.js';
import { persistHands } from './memory/hands.js';
import { persistModes } from './memory/modes.js';
import { createFirstRun } from './memory/first-run.js';
import { createClaudeRunner, createClaudeStatusReader } from './sessions/claude-status.js';
import { buildWorkerEnv } from './sessions/worker.js';
import { persistFirstRun } from './memory/onboarded.js';
import { describeClaude, findClaude } from './sessions/claude-bin.js';
import { createTaskEffects } from './crew/task-effects.js';
import { SessionManager, connectStore } from './sessions/manager.js';
import { followRemovals } from './sessions/removed.js';
import { type SecretCopy, startSecretSweep } from './sessions/secrets.js';
import { loadTranscript, restoreHistory } from './sessions/history.js';
import { listRecordsOf, loadRegistry, type Registry, renameSession } from './sessions/registry.js';
import { listKept } from './state/gone.js';
import { Store } from './state/store.js';
import { connectTimers } from './state/timers.js';
import { connectMachines, readMachineStatuses } from './remote/cockpit-machines.js';
import { createAnnouncer } from './announce/announce.js';
import { startAnnounceFeed } from './os/announce-feed.js';
import { createOs } from './os/os.js';
import { createChangelog } from './changelog/changelog.js';
import { createPush } from './push/push-service.js';

const WORKTREE_POLL_MS = 10_000;

const paths = resolvePaths();

configureLog({ file: paths.logFile });

const log = createLogger('main');

const token = ensureToken(paths);
// Lets a page send words without a microphone — demos and screenshots, never by default.
const isSpeechSimulated = process.env.VOICEOS_DEBUG_SPEECH === '1';
const store = new Store();

const readClaudeBin = () => findClaude(paths.home);

log.info('claude executable', { bin: describeClaude(readClaudeBin()) });

renameSession({ file: paths.sessionsFile, from: LEGACY_SETUP_REF, to: SETUP_REF });

const crew = new CrewAdapter();
// Every image a session shows is stored here, by content; /media serves this folder alone.
const mediaDir = join(paths.voiceDir, 'media');
const MEDIA_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
// Before the histories restore: a restore stores again any old picture a stream still shows.
const sweptMedia = sweepMedia({ dir: mediaDir, maxAgeMs: MEDIA_KEPT_MS, now: Date.now() });

if (sweptMedia > 0) {
	log.info('old media removed', { count: sweptMedia });
}

// Secrets one session copied to another, with the developer's OK: a day at most.
const secretsDir = join(paths.voiceDir, 'secrets');

onEnd(startSecretSweep(secretsDir, (count) => log.info('old secret copies removed', { count })));

// Files the developer attached, by content; a session's Claude reads them at their path.
const attachmentsDir = join(paths.voiceDir, 'attachments');
const sweptAttachments = sweepAttachments({
	dir: attachmentsDir,
	maxAgeMs: ATTACHMENTS_KEPT_MS,
	now: Date.now(),
});

if (sweptAttachments > 0) {
	log.info('old attachments removed', { count: sweptAttachments });
}

// Set once the machines are connected: a secret read here may be for an asker on another machine.
let deliverSecret: ((copy: SecretCopy) => void) | null = null;

// What the sessions do, told to crew for the changelog, and its entries summed up.
const changelog = createChangelog({
	voiceDir: paths.voiceDir,
	home: paths.home,
	findClaude: readClaudeBin,
});

const manager = new SessionManager({
	changelog: changelog.recorder,
	findClaude: readClaudeBin,
	mediaDir,
	attachmentsDir,
	secretsDir,
	onSecret: (copy) => deliverSecret?.(copy),
	...connectStore(store),
	registryFile: paths.sessionsFile,
	home: paths.home,
	fetchOrientation: (ref) =>
		ref === SETUP_REF ? Promise.resolve(SETUP_ORIENTATION) : crew.fetchOrientation(ref),
	runCrew: spawnRunner,
	// A claim or a status changed here: the list shows it without waiting for the poll.
	onTasksChanged: () => void machines.refreshWorktrees(),
});

onEnd(() => manager.stopAll());
// The last words of each session, before nothing is left to hand them over.
onEnd(() => changelog.stop());

// A key saved while crew's server runs (Settings, crew server keys set) is used from the next request.
const keys = watchKeys({ paths });

onEnd(() => keys.stop());

connectTimers(store);

// Chat: its sessions live here, and only this process ever holds the providers' keys.
const os = createOs({
	readKeys: () => keys.current,
	saveNote: (text) => store.dispatch({ type: 'save_debug_note', text }),
	canSimulate: isSpeechSimulated,
});

// Before the sockets go: an open voice line is billed until it hangs up.
onEnd(() => os.stop());

// Made again when the Anthropic key changes, so one set while crew runs words the next turn's news.
// Asked only while a tab could show it and that key is set (os.canAnnounce).
let announcer = {
	apiKey: keys.current.anthropic,
	announce: createAnnouncer({ apiKey: keys.current.anthropic }),
};

startAnnounceFeed({
	subscribe: (listener) => store.subscribe(listener),
	initialState: store.state,
	announce: (event) => {
		const apiKey = keys.current.anthropic;

		if (apiKey !== announcer.apiKey) {
			announcer = { apiKey, announce: createAnnouncer({ apiKey }) };
		}

		return announcer.announce(event);
	},
	tab: os,
	boot: randomBytes(3).toString('hex'),
});

// The page's debug notes: what the sessions were doing then, beside the developer's words (crew server debug-notes).
store.onEffect((effect) => {
	if (effect.type !== 'save_debug_note') {
		return;
	}

	const note = createDebugNote({
		state: store.state,
		text: effect.text,
		now: Date.now(),
		...(effect.ref === undefined ? {} : { ref: effect.ref }),
	});

	log.warn('debug note', { text: effect.text, view: note.view });

	try {
		saveDebugNote(paths.debugNotesFile, note);
	} catch (error) {
		log.error('debug note not saved', { error: String(error) });
	}
});

// Assigned once the gateway starts below; the recorded state names its port.
let gateway: ReturnType<typeof startGateway> | null = null;

const firstRun = createFirstRun(store);

// The conversations of these sessions, shown from what Claude Code kept of them.
const restore = (sessions: Registry): Promise<void> =>
	restoreHistory({
		dispatch: (observation) => store.dispatch(observation),
		sessions,
		getCwd: (ref) => store.state.sessions[ref]?.cwd ?? null,
		getImageSource: (ref) => store.state.sessions[ref],
		mediaDir,
		loadMessages: loadTranscript,
	});

const endRemoved = followRemovals({
	crew,
	readManager: () => manager,
	// The list lets go of a session once it has stopped.
	onEnded: () => void machines.refreshWorktrees(),
	listKept: () => listKept(store.state),
	onMoved: (ref) => void restore(listRecordsOf(paths.sessionsFile, ref)),
});

const machines = connectMachines({
	store,
	onListed: (listed) => {
		firstRun.noteListed(listed);
		void endRemoved(listed);
	},
	voiceDir: paths.voiceDir,
	home: paths.home,
	mediaDir,
	attachmentsDir,
	secretsDir,
	crew,
	runCrew: spawnRunner,
	manager,
	onStatusesChanged: () => recordState(),
});

onEnd(() => machines.stop());
deliverSecret = machines.deliverSecret;

persistFirstRun({ store, file: paths.onboardedFile });

const startedAt = new Date().toISOString();

// crew reads the port and pid from here, and `crew server machines ls` each machine's status.
function recordState(): void {
	if (!shouldRecordState(process.env) || !gateway) {
		return;
	}

	try {
		writeFileSync(
			paths.stateFile,
			JSON.stringify(
				{
					port: gateway.port,
					pid: process.pid,
					startedAt,
					machines: readMachineStatuses(store.state),
				},
				null,
				2,
			),
		);
	} catch (error) {
		log.warn('state not recorded', { error: String(error) });
	}
}

await machines.refreshWorktrees();
void machines.monitorDevServers();

// Before the active set: the sessions it starts start in their saved mode.
persistModes({ store, file: paths.modesFile });
// Starts the active sessions of this Mac; a remote's start when its link is up.
persistActive({ store, file: paths.activeFile, legacyFile: paths.pinnedFile });
persistNames({ store, file: paths.namesFile });
persistColors({ store, file: paths.colorsFile });
// After the first listing: a hand-over made while the server was down (crew task hand) goes now.
persistHands({ store, file: paths.handsFile });

const pollTimer = setInterval(async () => {
	machines.loadMachines();
	await machines.refreshWorktrees();
	// Tools on the same cadence: one added with crew tool add from a terminal shows without a restart.
	await taskEffects({ type: 'refresh_tools' });
	await machines.monitorDevServers();
}, WORKTREE_POLL_MS);

onEnd(() => clearInterval(pollTimer));

const proxyPort = Number(process.env.VOICEOS_PROXY_PORT) || null;
const proxyHttpsPort = Number(process.env.VOICEOS_PROXY_HTTPS_PORT) || null;

// The page's door to crew on any machine.
const runSetupCommand = createSetupRunner({
	runLocal: spawnRunner,
	startLocal: startDetached,
	getLink: machines.getLink,
});

// Tasks and tools: the reducer's crew commands, on the workstream's machine.
const taskEffects = createTaskEffects({
	runSetupCommand,
	dispatch: (input) => store.dispatch(input),
	listTools: () => crew.listTools(),
});

store.onEffect(taskEffects);
await taskEffects({ type: 'refresh_tools' });

const phones = createPhones({ phonesFile: paths.phonesFile, seenFile: paths.phonesSeenFile });
const readTailscaleHost = createTailscaleHostReader(paths.tailscaleFile);

const push = createPush({
	file: paths.pushFile,
	subscribe: (listener) => store.subscribe(listener),
	readState: () => store.state,
	lastLook: os.lastOnScreen,
	hasPhone: phones.hasPhone,
	isRevoked: phones.isRevoked,
});

onEnd(() => push.stop());

gateway = startGateway({
	store,
	token,
	findPhone: phones.findPhone,
	hasPhone: phones.hasPhone,
	recordPhoneSeen: phones.recordSeen,
	push,
	port: Number(process.env.PORT) || readPort(),
	index,
	readMedia: (name) => readMediaFile({ name, dir: mediaDir }),
	runCrew: async (machine, command) => {
		const ran = await runSetupCommand(machine, command);

		// The page reads what is missing right after a save: the watcher would notice a moment too late.
		if (machine === LOCAL_MACHINE && command.type === 'keys_set') {
			keys.reload();
		}

		// A correction made on the page: the sessions are told of the entries as they are now.
		if (machine === LOCAL_MACHINE) {
			changelog.noteRan(toCrewArgv(command));
		}

		return ran;
	},
	os,
	attachFile: attachFileTo({
		readState: () => store.state,
		dispatch: (observation) => store.dispatch(observation),
		store: (params) => storeAttachment({ ...params, dir: attachmentsDir, mediaDir }),
	}),
	listAllowedOrigins: (port) =>
		listAllowedOrigins({
			port,
			proxyHost: process.env.VOICEOS_PROXY_HOST ?? null,
			proxyPort,
			proxyHttpsPort,
			tailscaleHost: readTailscaleHost(),
		}),
	firstRun,
	readClaude: createClaudeStatusReader({
		findClaude: readClaudeBin,
		run: createClaudeRunner(
			buildWorkerEnv({
				base: process.env,
				ref: SETUP_REF,
				home: paths.home,
				shouldKeepApiKey: false,
			}),
		),
	}),
	readHealth: () => ({
		pid: process.pid,
		seq: store.state.seq,
		sessions: manager.listRunning().length,
	}),
});

const port = gateway.port;

onEnd(() => gateway?.stop());
keepPort(port);

if (shouldRecordState(process.env)) {
	recordState();
} else {
	log.warn('not launched by crew: state not recorded, so crew keeps its own port and pid', {
		port,
	});
}

log.info('voice os ready', { port, url: `http://localhost:${port}/login?token=…` });

void restore(loadRegistry(paths.sessionsFile));

const shutdown = async (signal: string): Promise<void> => {
	log.info('shutting down', { signal });
	await endRun();
	process.exit(0);
};

// crew server stop kills the tmux session, which delivers SIGHUP.
for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT'] as const) {
	process.on(signal, shutdown);
	onEnd(() => process.off(signal, shutdown));
}

// Last: the endings above still tell it things.
onEnd(() => store.end());
