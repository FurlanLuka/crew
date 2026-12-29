import { existsSync } from 'node:fs';
import type { Effect } from '../state/reducer.js';
import type { Observation, SdkMode, Session, State } from '../shared/protocol.js';
import { runSessionAskFork } from './session-ask-fork.js';
import { readSecret, removeSessionSecrets, type SecretCopy } from './secrets.js';
import { createCrewGuard } from './crew-guard.js';
import { SessionAskBridge, storeSessionFiles } from './session-ask-tools.js';
import type { Gone } from '../shared/crew-lines.js';
import { createLogger } from '../log.js';
import { PermissionBridge } from './permissions.js';
import { type FolderId, isSameFolder, readFolderId } from './folder-id.js';
import {
	forgetSession,
	loadRegistry,
	markBriefed,
	recordSession,
	listRecordsOf,
	moveWorkstream,
} from './registry.js';
import { isChangingWork, runSideAnswer } from './side-answer.js';
import { Worker, buildWorkerEnv, type WorkerOptions } from './worker.js';
import { INSTALL_COMMAND, SIGN_IN_COMMAND } from '../shared/claude-commands.js';
import { appendVoiceContext, chatContextFor, versionOf } from './voice-context.js';
import { describeAttached, resolveAttachment, writeChunk } from './attachments.js';
import { baseRef, isTaskRef, SETUP_REF } from '../shared/machine-ref.js';
import { readBudgetLeft, type TaskInfo } from '../shared/tasks.js';
import { spawnRunner, type CrewRunner } from '../crew/adapter.js';
import {
	FORK_UNAVAILABLE_NOTICE,
	buildForkCompact,
	buildTaskGuard,
	buildTaskOrientation,
	createTaskHooks,
	type SpawnCrew,
} from './task-run.js';
import { TaskClaims } from './task-claims.js';
import type { ChangelogRecorder } from '../changelog/recorder.js';
import { readGuardedCommand } from '../state/commands.js';
import { readHandedTask } from '../state/tasks.js';

const log = createLogger('sessions');

const NO_CLAUDE = `Claude Code is not installed on this machine. Install it (${INSTALL_COMMAND}), run ${SIGN_IN_COMMAND} once to sign in, then restart this session.`;

// What the manager needs to know of a session to start it: the cockpit reads its store, a remote
// host its own worktree list.
export type SessionFacts = Pick<Session, 'cwd' | 'dirs' | 'isPinned' | 'status' | 'isRepoless'>;

interface StoreLike {
	readonly state: State;
	dispatch: (input: Observation) => State;
}

// The cockpit's wiring: sessions read from and report to its store.
export const connectStore = (
	store: StoreLike,
): Pick<SessionManagerOptions, 'readSession' | 'emit'> => ({
	readSession: (ref) => store.state.sessions[ref],
	emit: (observation) => void store.dispatch(observation),
});

export interface SessionManagerOptions {
	readSession: (ref: string) => SessionFacts | undefined;
	emit: (observation: Observation) => void;
	registryFile: string;
	home: string;
	fetchOrientation: (ref: string) => Promise<string>;
	shouldKeepApiKey?: boolean;
	model?: string;
	maxBudgetUsd?: number;
	// Asked at each start: Claude Code may be installed while crew runs.
	findClaude?: () => string | null | undefined;
	runQuery?: WorkerOptions['runQuery'];
	mediaDir?: string;
	// Files the developer attached, by id (sessions/attachments.ts); the paths go to Claude.
	attachmentsDir?: string;
	// Where secret copies for this machine's sessions are kept: a session's go when it stops.
	secretsDir?: string;
	// A secret the developer allowed, read here: its bytes go to the asker's machine beside the state.
	onSecret?: (copy: SecretCopy) => void;
	// crew on this machine, for a task's claim, spend and tools (tests stub it).
	runCrew?: CrewRunner;
	// What a task's worktree hooks spawn (tests stub it).
	spawnHook?: SpawnCrew;
	// The process a task's claim names: crew reads the run as interrupted once it is gone.
	ownerPid?: number;
	// A task's record changed here (a claim, its status): the list shows it sooner.
	onTasksChanged?: () => void;
	// The waits before each retry of a task's release that crew refused (tests shorten them).
	releaseRetryMs?: number[];
	// What happens in the sessions, told to crew for its changelog (unset: nothing is recorded).
	changelog?: ChangelogRecorder;
	// Whether a session's folder is there to start in (tests with made-up paths say yes).
	hasFolder?: (path: string) => boolean;
}

interface DescribeMissingFolderParams {
	ref: string;
	cwd: string;
	isRepoless: boolean;
}

export const describeMissingFolder = ({
	ref,
	cwd,
	isRepoless,
}: DescribeMissingFolderParams): string =>
	isRepoless
		? `Its folder is missing (${cwd}).`
		: `Its checkout is missing (${cwd}). Run crew setup ${baseRef(ref)} or verify it on its page (Workstreams).`;

const RENAMED = 'Its workstream was renamed: its earlier conversation goes on here.';
const REPLACED_FOLDER = 'Its folder was removed and made again. What you say next starts it there.';

export class SessionManager {
	// Owns processes, never state: every change it observes goes back through emit.
	private workers = new Map<string, Worker>();
	private pendingStarts = new Map<string, number>();
	// Each session's mode, from the main: what its worker starts in.
	private modes = new Map<string, SdkMode>();
	// A forked task's /compact, sent ahead of its first words to that worker.
	private firstInputs = new Map<string, { worker: Worker; text: string }>();
	// The folder each worker started in: a path outlives the folder it named.
	private folders = new Map<string, { path: string; id: FolderId }>();
	private generation = 0;
	private isEnded = false;
	private tasks: TaskClaims;
	readonly permissions: PermissionBridge;
	readonly peers: SessionAskBridge;

	constructor(private options: SessionManagerOptions) {
		const { emit } = options;

		this.permissions = new PermissionBridge(
			(ask) => emit({ type: 'ask_opened', ask }),
			(askId) => emit({ type: 'ask_closed', askId }),
		);
		this.peers = new SessionAskBridge({
			emit,
			...(options.attachmentsDir ? { attachmentsDir: options.attachmentsDir } : {}),
			...(options.mediaDir ? { mediaDir: options.mediaDir } : {}),
		});
		this.tasks = new TaskClaims({
			runCrew: (args) => this.crew(args),
			emit,
			registryFile: options.registryFile,
			stopSession: (ref) => this.stop(ref),
			...(options.spawnHook ? { spawnHook: options.spawnHook } : {}),
			...(options.ownerPid ? { ownerPid: options.ownerPid } : {}),
			...(options.onTasksChanged ? { onTasksChanged: options.onTasksChanged } : {}),
			...(options.releaseRetryMs ? { releaseRetryMs: options.releaseRetryMs } : {}),
		});
	}

	handle = (effect: Effect): void | Promise<void> => {
		switch (effect.type) {
			case 'worker_start':
				this.modes.set(effect.ref, effect.mode);

				return this.start(effect.ref, Boolean(effect.isIdle));
			case 'worker_send':
				return this.send(effect);
			case 'attachment_chunk':
				return this.receiveChunk(effect);
			case 'worker_stop':
				return this.stop(effect.ref);
			case 'worker_interrupt':
				return this.workers.get(effect.ref)?.interrupt();
			case 'worker_set_mode':
				// Kept even before the worker exists: a start still waiting on its orientation uses it.
				this.modes.set(effect.ref, effect.mode);

				return this.workers.get(effect.ref)?.setMode(effect.mode);
			case 'worker_reload':
				return this.workers.get(effect.ref)?.reload(effect.kind, Boolean(effect.force));
			case 'worker_set_model':
				return this.workers.get(effect.ref)?.setModel(effect.model);
			case 'side_answer':
				return this.answerAside(effect);
			case 'session_fork':
				return this.answerSessionAsk(effect);
			case 'secret_transfer':
				return this.copySecret(effect);
			case 'session_ask_answered':
				if (!this.peers.answer(effect.id, { text: effect.text, files: effect.files })) {
					log.debug('peer answer for no waiting call', { ref: effect.ref, id: effect.id });
				}

				return;
			case 'resolve_ask':
				if (!this.permissions.answer(effect.askId, effect.result)) {
					log.debug('ask already settled', { askId: effect.askId });
				}

				return;
			default:
				return;
		}
	};

	// A task takes words only under a claim (task-claims.ts); any other session takes them at once. A
	// forked task's /compact goes first, as a send of its own: each is one turn the claim counts.
	private send(effect: Extract<Effect, { type: 'worker_send' }>): void | Promise<void> {
		const { ref } = effect;
		const worker = this.workers.get(ref);

		if (!worker) {
			return;
		}

		const first = this.firstInputs.get(ref);

		this.firstInputs.delete(ref);

		const compacted = first?.worker === worker ? this.deliver(ref, worker, first.text) : undefined;
		const sent = this.deliver(ref, worker, effect.text, this.noteFor(effect), (id) =>
			this.recordSent(effect, id),
		);

		return compacted || sent ? Promise.all([compacted, sent]).then(() => undefined) : undefined;
	}

	// Once it is on its way: words a refused claim held back were never said to the session.
	private recordSent(effect: Extract<Effect, { type: 'worker_send' }>, id: string): void {
		const { changelog } = this.options;
		const { ref, text, note } = effect;
		const task = readHandedTask({ text, note });

		if (task !== null) {
			changelog?.handed(ref, task);
		} else if (!effect.isInfo && readGuardedCommand(text) === null) {
			changelog?.told(ref, { id, text });
		}
	}

	private deliver(
		ref: string,
		worker: Worker,
		text: string,
		note?: string,
		onSent?: (id: string) => void,
	): void | Promise<void> {
		const deliver = () => {
			const id = worker.send(text, note);

			onSent?.(id);
		};

		return isTaskRef(ref)
			? this.tasks.send(ref, deliver, () => this.workers.get(ref) === worker)
			: deliver();
	}

	// The main session's conversation a task's first run starts from: only when the task asks for
	// it and has no conversation of its own yet. Said on its stream when the main has none.
	private readForkSource(ref: string, info: TaskInfo, hasOwn: boolean): string | null {
		if (!info.fork_main || hasOwn) {
			return null;
		}

		const main = loadRegistry(this.options.registryFile)[baseRef(ref)]?.sessionId ?? null;

		if (!main) {
			log.info('fork: the main session has no conversation', { ref });
			this.options.emit({ type: 'session_notice', ref, text: FORK_UNAVAILABLE_NOTICE });
		}

		return main;
	}

	// The words' note and where their files are on this machine, read ahead of the words.
	private noteFor(effect: Extract<Effect, { type: 'worker_send' }>): string | undefined {
		const { ref, text, isInfo } = effect;
		const note = this.filesNoteFor(effect);
		// A command is read as one only from the start of a message.
		const reminder = isInfo || text.startsWith('/') ? '' : this.options.changelog?.reminderFor(ref);

		return reminder ? [reminder.trimEnd(), note].filter(Boolean).join('\n\n') : note;
	}

	private filesNoteFor({ ref, note, attachments }: Extract<Effect, { type: 'worker_send' }>) {
		const dir = this.options.attachmentsDir;

		if (!attachments?.length || !dir) {
			return note;
		}

		const paths = attachments.flatMap((attachment) => {
			const path = resolveAttachment(dir, attachment.id);

			if (!path) {
				log.warn('attachment not on this machine', { ref, id: attachment.id });
			}

			return path ? [path] : [];
		});

		if (paths.length === 0) {
			return note;
		}

		return [note, describeAttached(paths)].filter(Boolean).join('\n\n');
	}

	private receiveChunk({
		ref,
		id,
		index,
		total,
		base64,
	}: Extract<Effect, { type: 'attachment_chunk' }>) {
		const dir = this.options.attachmentsDir;

		if (!dir) {
			return;
		}

		const outcome = writeChunk({ dir, id, index, total, base64 });

		if (outcome === 'refused') {
			log.warn('attachment chunk refused', { ref, id, index, total });
		} else if (outcome === 'done') {
			log.info('attachment received', { ref, id });
		}
	}

	private async answerAside({
		ref,
		itemId,
		question,
		note,
	}: Extract<Effect, { type: 'side_answer' }>): Promise<void> {
		const worker = this.workers.get(ref);
		const outcome = worker
			? await runSideAnswer({
					launch: worker.launch,
					sessionId: worker.id,
					// Read ahead of the question, as a turn reads it (worker.send).
					question: note ? `${note}\n\n${question}` : question,
					runQuery: this.options.runQuery,
				})
			: ({ status: 'queued', reason: 'no running session' } as const);

		this.options.emit({
			type: 'aside_settled',
			ref,
			itemId,
			question,
			status: outcome.status,
			answer: outcome.status === 'answered' ? outcome.answer : null,
			...(isChangingWork(outcome) ? { isChangingWork: true } : {}),
		});
	}

	// Another session's ask: a read-only copy of this one answers; the session itself goes on.
	private async answerSessionAsk({
		ref,
		id,
		fromLabel,
		question,
	}: Extract<Effect, { type: 'session_fork' }>): Promise<void> {
		const worker = this.workers.get(ref);
		const outcome = worker
			? await runSessionAskFork({
					launch: worker.launch,
					sessionId: worker.id,
					fromLabel,
					question,
					onItem: (item) => this.options.emit({ type: 'session_fork_item', ref, id, item }),
					...(this.options.runQuery ? { runQuery: this.options.runQuery } : {}),
				})
			: { status: 'failed' as const, answer: 'it is not running', files: [], read: [] };
		const { attachmentsDir, mediaDir } = this.options;
		const handed = worker
			? storeSessionFiles({
					paths: outcome.files,
					roots: { cwd: worker.launch.cwd, dirs: worker.launch.dirs },
					...(attachmentsDir ? { attachmentsDir } : {}),
					...(mediaDir ? { mediaDir } : {}),
				})
			: { files: [], refused: [] };
		const refusedNote = handed.refused.length
			? `\n\n(Not handed over: ${handed.refused.join('; ')}.)`
			: '';

		this.options.emit({
			type: 'session_fork_settled',
			ref,
			id,
			status: outcome.status,
			answer: `${outcome.answer}${outcome.status === 'answered' ? refusedNote : ''}`,
			files: handed.files,
			read: outcome.read,
		});
	}

	private copySecret({ ref, id, what, toRef }: Extract<Effect, { type: 'secret_transfer' }>): void {
		const session = this.options.readSession(ref);
		const read = session
			? readSecret(what, { cwd: session.cwd, dirs: session.dirs })
			: ({ ok: false, reason: 'that session is not on this machine' } as const);

		if (!read.ok || !this.options.onSecret) {
			const reason = read.ok ? 'secrets cannot be copied from here' : read.reason;

			log.info('secret not copied', { ref, id, reason });
			this.options.emit({ type: 'secret_transferred', ref, id, path: null, reason });

			return;
		}

		// The name and size only: never the value.
		log.info('secret read', { ref, id, bytes: read.bytes.length });
		this.options.onSecret({ id, toRef, name: read.name, bytes: read.bytes });
	}

	listRunning(): string[] {
		return [...this.workers.keys()];
	}

	// The workstreams something is kept of here: a session that runs, or its conversation's record.
	listHeld(): string[] {
		const refs = [...this.workers.keys(), ...Object.keys(loadRegistry(this.options.registryFile))];

		return [...new Set(refs.map(baseRef))].filter((ref) => ref !== SETUP_REF);
	}

	// Its workstream is gone from crew: its session and its tasks' stop. Removed, their records go, so one
	// made again under the name starts a conversation of its own; renamed, they go on under the new name.
	endGone(ref: string, { movedTo }: Gone): void {
		const { registryFile, emit } = this.options;
		const listRunningOf = (base: string): string[] =>
			[...this.workers.keys(), ...this.pendingStarts.keys()].filter(
				(other) => baseRef(other) === base,
			);
		const running = listRunningOf(ref);

		for (const each of running) {
			this.stop(each);
		}

		if (movedTo === null) {
			for (const kept of Object.keys(listRecordsOf(registryFile, ref))) {
				forgetSession(registryFile, kept);
			}
		} else {
			// One that began under the new name before the rename was noticed; the error keeps its queued words.
			for (const early of listRunningOf(movedTo)) {
				this.stop(early);
				emit({ type: 'worker_exited', ref: early, error: RENAMED });
			}

			moveWorkstream({ file: registryFile, from: ref, to: movedTo });
		}

		for (const moded of [...this.modes.keys()].filter((other) => baseRef(other) === ref)) {
			this.modes.delete(moded);
		}

		// Before the exits, which let go of the words shown there.
		emit({ type: 'workstream_gone', ref, movedTo });

		for (const each of running) {
			emit({ type: 'worker_exited', ref: each, error: null });
		}
	}

	// A folder deleted and made again leaves its Claude in the deleted one: that Claude stops, and the
	// next words start the conversation again in the new one.
	stopMisplaced(): void {
		for (const [ref, folder] of [...this.folders]) {
			const now = readFolderId(folder.path);

			if (this.workers.has(ref) && now !== null && !isSameFolder(folder.id, now)) {
				log.info('its folder was made again: stopped', { ref });
				this.stop(ref);
				this.options.emit({ type: 'worker_exited', ref, error: REPLACED_FOLDER });
			}
		}
	}

	// For good: what still comes in starts nothing.
	stopAll(): void {
		this.isEnded = true;
		this.pendingStarts.clear();

		for (const ref of [...this.workers.keys()]) {
			this.stop(ref);
		}
	}

	private async loadOrientation(ref: string): Promise<string> {
		try {
			return await this.options.fetchOrientation(ref);
		} catch (error) {
			log.warn('no orientation prompt', { ref, error: String(error) });

			return '';
		}
	}

	private async start(ref: string, isIdle = false): Promise<void> {
		const { readSession, registryFile, home } = this.options;

		if (this.isEnded || !readSession(ref) || this.workers.has(ref) || this.pendingStarts.has(ref)) {
			return;
		}

		// The generation per ref lets a stop during the orientation wait win, and stops a twin spawn.
		const generation = ++this.generation;

		this.pendingStarts.set(ref, generation);

		if (isTaskRef(ref)) {
			this.tasks.noteStart(ref, generation);
		}

		const env = buildWorkerEnv({
			base: process.env,
			ref,
			home,
			shouldKeepApiKey: this.options.shouldKeepApiKey ?? false,
		});
		const record = loadRegistry(registryFile)[ref];
		const resumeId = record?.sessionId ?? null;
		// Read beside the orientation: the first words get their reminder too.
		const briefed = this.options.changelog?.refresh(ref);
		const orientation = await this.loadOrientation(ref);

		if (briefed) {
			await briefed;
		}

		const costTotal = record?.costTotal ?? 0;
		const task = isTaskRef(ref)
			? await this.tasks.prepare({ ref, generation, env, costTotal, isIdle })
			: null;

		if (this.pendingStarts.get(ref) !== generation) {
			log.info('start cancelled while preparing', { ref });

			if (task) {
				this.tasks.releaseIfLatest(ref, generation);
			}

			return;
		}

		this.pendingStarts.delete(ref);

		const session = readSession(ref);

		if (!session || session.status === 'stopped' || task === false) {
			if (task) {
				this.tasks.releaseIfLatest(ref, generation);
			}

			return;
		}

		const budgetLeft = task ? readBudgetLeft(task.info) : null;
		const forkFrom = task ? this.readForkSource(ref, task.info, Boolean(resumeId)) : null;
		const guard = task
			? buildTaskGuard({
					folder: task.workdir,
					isRepoless: Boolean(session.isRepoless),
					checkouts: [session, readSession(baseRef(ref))].flatMap((facts) =>
						facts ? [facts.cwd, ...facts.dirs] : [],
					),
					home,
					claudeConfigDir: env.CLAUDE_CONFIG_DIR,
				})
			: null;
		const taskOrientation = task
			? buildTaskOrientation({ ref, id: task.info.id, isRepoless: Boolean(session.isRepoless) })
			: '';
		// A task works in its own copy, never the real checkouts: crew made it before Claude starts.
		const cwd = task ? task.workdir : session.cwd;

		const releaseTask = (): void => {
			if (task) {
				this.tasks.releaseIfLatest(ref, generation);
			}
		};

		// Claude Code started in a folder that is gone dies with a message about its native binary
		// and libc: the real reason is said instead, and nothing starts.
		if (!(this.options.hasFolder ?? existsSync)(cwd)) {
			log.warn('start refused: no folder', { ref, cwd });

			const text = describeMissingFolder({ ref, cwd, isRepoless: Boolean(session.isRepoless) });

			releaseTask();
			this.options.emit({ type: 'session_notice', ref, text });
			this.options.emit({ type: 'worker_exited', ref, error: text });

			return;
		}

		const claudeBin = this.options.findClaude?.();

		// null: none on this machine. Started anyway, the SDK's own error would name its files, not this.
		if (claudeBin === null) {
			log.warn('start refused: no claude', { ref });
			releaseTask();
			// No line in the stream: the card says it already, and an empty Crew shows how to install it.
			this.options.emit({ type: 'worker_exited', ref, error: NO_CLAUDE });

			return;
		}

		// What a session made before today's prompt is told once. Crew's orientation is crew's own words,
		// so a change to it reaches the conversation it already has; another's is read from its repos.
		const context = session.isPinned ? appendVoiceContext(orientation, ref) : chatContextFor(ref);
		const briefing = versionOf(context);

		let claudeVersion: string | null = null;
		const worker = new Worker({
			ref,
			cwd,
			dirs: session.dirs,
			...(this.options.mediaDir ? { mediaDir: this.options.mediaDir } : {}),
			isPinned: session.isPinned,
			// Even without crew's orientation, a session must know it runs in crew's Chat.
			orientation: appendVoiceContext(
				[orientation, taskOrientation].filter(Boolean).join('\n\n'),
				ref,
			),
			resumeId,
			...(forkFrom ? { forkFrom } : {}),
			env,
			permissions: this.permissions,
			emit: (observation) => {
				const isReplaced =
					this.pendingStarts.has(ref) || (this.workers.get(ref) ?? worker) !== worker;

				// A stopped one's late exit says nothing of the one started since, and would end it.
				if (observation.type === 'worker_exited' && isReplaced) {
					return;
				}

				if (observation.type === 'worker_exited' && this.workers.get(ref) === worker) {
					this.workers.delete(ref);
					this.ended(ref);
				}

				if (observation.type === 'turn_ended') {
					this.tasks.recordSpend(ref, observation.costUsd);
				}

				this.options.emit(observation);

				if (observation.type === 'turn_ended' && task && this.workers.get(ref) === worker) {
					this.tasks.turnEnded(ref, observation);
				}
			},
			onSessionId: (sessionId) => recordSession({ file: registryFile, ref, sessionId, briefing }),
			briefing: {
				context,
				pending: Boolean(resumeId) && record?.briefing !== briefing,
				onBriefed: () => markBriefed(registryFile, ref, briefing),
			},
			onResumeFailed: () => forgetSession(registryFile, ref),
			onMessage: (message) => {
				// One stopped and started again may still have a last word: it is not the new one's.
				if (this.workers.get(ref) === worker) {
					this.options.changelog?.read(ref, message);
				}
			},
			runQuery: this.options.runQuery,
			model: this.options.model,
			// A task's budget is crew's: what is left of it caps this run (never 0: refused above).
			maxBudgetUsd: budgetLeft ?? this.options.maxBudgetUsd,
			...(guard
				? {
						hooks: createTaskHooks({
							ref,
							env,
							guard,
							...(this.options.spawnHook ? { spawn: this.options.spawnHook } : {}),
						}),
					}
				: {}),
			// The Crew session runs crew itself: anything destructive waits on the developer.
			...(session.isPinned
				? { hooks: createCrewGuard({ ref, readClaudeVersion: () => claudeVersion }) }
				: {}),
			onClaudeVersion: (version) => {
				claudeVersion = version;
			},
			permissionMode: this.modes.get(ref) ?? 'auto',
			claudeBin,
			peerServer: () =>
				this.peers.serverFor(
					ref,
					{ cwd, dirs: session.dirs },
					task ? { ref, runCrew: this.crew } : undefined,
				),
		});

		this.workers.set(ref, worker);

		const folderId = readFolderId(cwd);

		if (folderId) {
			this.folders.set(ref, { path: cwd, id: folderId });
		}

		if (task && forkFrom) {
			log.info('task forked from its main session', { ref });
			this.firstInputs.set(ref, {
				worker,
				text: buildForkCompact({ ref, title: task.info.title, folder: task.workdir }),
			});
		}

		if (task) {
			this.tasks.opened(ref, { isIdle: task.isIdle, costTotal });
		}

		worker.start();
	}

	private stop(ref: string): void {
		const wasPending = this.pendingStarts.delete(ref);
		const worker = this.workers.get(ref);

		if (!worker) {
			// Nothing runs and no start will release it: a claim this manager left behind goes, and
			// whoever waits for the release (a close) hears of it.
			if (!wasPending && isTaskRef(ref)) {
				this.tasks.releaseLeftover(ref);
			}

			return;
		}

		this.workers.delete(ref);
		worker.stop();
		this.ended(ref);
	}

	private get crew(): CrewRunner {
		return this.options.runCrew ?? spawnRunner;
	}

	// Stopped or exited, it waits on no other session any more, and its secret copies go.
	private ended(ref: string): void {
		this.firstInputs.delete(ref);
		this.folders.delete(ref);
		this.options.changelog?.exited(ref);
		this.peers.settleRef(ref, 'The session ended.');

		if (isTaskRef(ref)) {
			this.tasks.closed(ref);
		}

		if (this.options.secretsDir) {
			removeSessionSecrets(this.options.secretsDir, ref);
		}
	}
}
