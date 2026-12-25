import { randomBytes } from 'node:crypto';
import { LOCAL_MACHINE } from './shared/machine-ref.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMediaFile, sweepMedia } from './sessions/media.js';
import { ATTACHMENTS_KEPT_MS, storeAttachment, sweepAttachments } from './sessions/attachments.js';
import index from './web/index.html';
import { ensureToken, missingFor, resolvePaths, shouldRecordState, type Keys } from './config.js';
import { watchKeys } from './key-watcher.js';
import { CrewAdapter, spawnRunner, startDetached } from './crew/adapter.js';
import { createSetupRunner } from './crew/api.js';
import { listAllowedOrigins } from './gateway/auth.js';
import { startGateway } from './gateway/server.js';
import { createPhones, createTailscaleHostReader } from './gateway/phones.js';
import { attachFileTo } from './gateway/attach.js';
import { createClientMessageHandler } from './gateway/client-messages.js';
import { configureLog, createLogger } from './log.js';
import {
	LEGACY_SETUP_REF,
	SETUP_ORIENTATION,
	SETUP_REF,
	createSetupWorktree,
} from './sessions/setup-session.js';
import { createDebugNote, saveDebugNote } from './memory/debug-notes.js';
import { persistView } from './memory/view.js';
import { persistActive } from './memory/active.js';
import { persistNames } from './memory/names.js';
import { persistGroups } from './memory/groups.js';
import { persistHands } from './memory/hands.js';
import { persistModes } from './memory/modes.js';
import { persistOnboarded } from './memory/onboarded.js';
import { resolveClaudeBin, isCompiled } from './sessions/claude-bin.js';
import { createTaskEffects } from './crew/task-effects.js';
import { dismissUpgradeNotice, takeUpgradeNotice } from './memory/upgrade-notice.js';
import { SessionManager, connectStore } from './sessions/manager.js';
import { type SecretCopy, startSecretSweep } from './sessions/secrets.js';
import { loadTranscript, restoreHistory } from './sessions/history.js';
import { loadRegistry, renameSession } from './sessions/registry.js';
import { Store } from './state/store.js';
import { VoiceInput } from './speech/voice-in.js';
import { connectTimers } from './state/timers.js';
import { connectMachines, readMachineStatuses } from './remote/cockpit-machines.js';
import { createAnnouncer } from './announce/announce.js';
import { startAnnounceFeed } from './os/announce-feed.js';
import { createOs } from './os/os.js';

const WORKTREE_POLL_MS = 10_000;

const paths = resolvePaths();

configureLog({ file: paths.logFile });

const log = createLogger('main');

const token = ensureToken(paths);
// Lets a page inject dictated words (window.voiceos.say) — demos and screenshots, never by default.
const isSpeechSimulated = process.env.VOICEOS_DEBUG_SPEECH === '1';
const store = new Store();

const claudeBin = resolveClaudeBin({
	override: process.env.VOICEOS_CLAUDE_BIN,
	compiled: isCompiled(),
	which: (command) => Bun.which(command),
});

// What the page's setup sheet lists: the Soniox key, again whenever it changes, and claude.
const reportMissing = (keys: Keys): void => {
	store.dispatch({ type: 'setup', missing: missingFor({ keys, paths, claudeBin }) });
};

log.info('claude executable', { bin: claudeBin ?? 'sdk-bundled' });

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

startSecretSweep(secretsDir, (count) => log.info('old secret copies removed', { count }));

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

const manager = new SessionManager({
	claudeBin: claudeBin ?? undefined,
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

// A key saved while Voice OS runs (the page's keys sheet, crew server keys set) is used from the next
// dictation on, and the page's missing list follows.
const keys = watchKeys({ paths, onChange: reportMissing });

reportMissing(keys.current);
connectTimers(store);

// The Voice OS tab: its sessions live here, and only this process ever holds the providers' keys.
const os = createOs({
	readKeys: () => keys.current,
	saveNote: (text) => store.dispatch({ type: 'save_debug_note', text }),
	canSimulate: isSpeechSimulated,
});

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

// The page's debug notes: what it showed then, beside the developer's words (crew server debug-notes).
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

// Assigned once the gateway starts below; dictated words reach their tab through it.
let gateway: ReturnType<typeof startGateway> | null = null;

const machines = connectMachines({
	store,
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

deliverSecret = machines.deliverSecret;

const voiceIn = new VoiceInput({
	store,
	get apiKey() {
		return keys.current.soniox;
	},
	onWords: (client, text) => void gateway?.send(client, { type: 'dictation_words', text }),
	onKept: (client, text) => void gateway?.send(client, { type: 'dictation_kept', text }),
	onError: (client, message) => void gateway?.send(client, { type: 'dictation_error', message }),
	debugAudioDir: process.env.VOICEOS_DEBUG_AUDIO === '1' ? paths.debugAudioDir : null,
});

persistOnboarded({ store, file: paths.onboardedFile });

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
// Before the view: a saved session view opened from Active finds its session already active. Starts
// the active sessions of this Mac; a remote's start when its link is up.
persistActive({ store, file: paths.activeFile, legacyFile: paths.pinnedFile });
persistNames({ store, file: paths.namesFile });
// After the active set (groups keep only active members), before the view: a saved session view
// outside the open group then closes it once.
persistGroups({ store, file: paths.groupsFile });
// After the first listing: a hand-over made while Voice OS was down (crew task hand) goes now.
persistHands({ store, file: paths.handsFile });
persistView({ store, file: paths.viewFile });

const pollTimer = setInterval(async () => {
	machines.loadMachines();
	await machines.refreshWorktrees();
	// Tools on the same cadence: one added with crew tool add from a terminal shows without a restart.
	await taskEffects({ type: 'refresh_tools' });
	await machines.monitorDevServers();
}, WORKTREE_POLL_MS);

const proxyPort = Number(process.env.VOICEOS_PROXY_PORT) || null;
const proxyHttpsPort = Number(process.env.VOICEOS_PROXY_HTTPS_PORT) || null;

// Set up's door to crew on any machine.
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

const upgradeNotice = takeUpgradeNotice({
	markerFile: join(paths.voiceDir, 'upgrade-8.json'),
	sessionsFile: paths.sessionsFile,
});

if (upgradeNotice) {
	store.dispatch({ type: 'upgrade_notice', text: upgradeNotice });

	const unsubscribe = store.subscribe((_stamped, state) => {
		if (state.upgradeNotice === null) {
			dismissUpgradeNotice(join(paths.voiceDir, 'upgrade-8.json'));
			unsubscribe();
		}
	});
}

const phones = createPhones({ phonesFile: paths.phonesFile, seenFile: paths.phonesSeenFile });
const readTailscaleHost = createTailscaleHostReader(paths.tailscaleFile);

gateway = startGateway({
	store,
	token,
	findPhone: phones.findPhone,
	hasPhone: phones.hasPhone,
	recordPhoneSeen: phones.recordSeen,
	port: Number(process.env.PORT) || 0,
	index,
	readMedia: (name) => readMediaFile({ name, dir: mediaDir }),
	runCrew: async (machine, command) => {
		const ran = await runSetupCommand(machine, command);

		// The page reads what is missing right after a save: the watcher would notice a moment too late.
		if (machine === LOCAL_MACHINE && command.type === 'keys_set') {
			keys.reload();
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
	onMessage: createClientMessageHandler({ store, voiceIn, isSpeechSimulated }),
	onAudio: (chunk, client) => voiceIn.pushAudio(client, chunk),
	onDisconnect: (client) => voiceIn.disconnect(client),
	readHealth: () => ({
		pid: process.pid,
		seq: store.state.seq,
		sessions: manager.listRunning().length,
	}),
});

const port = gateway.port;

if (shouldRecordState(process.env)) {
	recordState();
} else {
	log.warn('not launched by crew: state not recorded, so crew keeps its own port and pid', {
		port,
	});
}

log.info('voice os ready', { port, url: `http://localhost:${port}/login?token=…` });

void restoreHistory({
	dispatch: (observation) => store.dispatch(observation),
	sessions: loadRegistry(paths.sessionsFile),
	getCwd: (ref) => store.state.sessions[ref]?.cwd ?? null,
	getImageSource: (ref) => store.state.sessions[ref],
	mediaDir,
	loadMessages: loadTranscript,
});

const shutdown = async (signal: string): Promise<void> => {
	log.info('shutting down', { signal });
	clearInterval(pollTimer);
	manager.stopAll();
	machines.stop();
	keys.stop();
	// Before the sockets go: an open voice line is billed until it hangs up.
	await os.stop();
	gateway?.stop();
	process.exit(0);
};

// crew server stop kills the tmux session, which delivers SIGHUP.
process.on('SIGHUP', () => void shutdown('SIGHUP'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
