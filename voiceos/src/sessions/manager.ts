import type { Effect } from '../state/reducer.js';
import type { Observation, SdkMode, Session, State } from '../shared/protocol.js';
import { runSessionAskFork } from './session-ask-fork.js';
import { readSecret, removeSessionSecrets, type SecretCopy } from './secrets.js';
import { SessionAskBridge, storeSessionFiles } from './session-ask-tools.js';
import { createLogger } from '../log.js';
import { PermissionBridge } from './permissions.js';
import {
	forgetSession,
	loadRegistry,
	markBriefed,
	recordCostTotal,
	recordSession,
} from './registry.js';
import { isChangingWork, runSideAnswer } from './side-answer.js';
import { Worker, buildWorkerEnv, type WorkerOptions } from './worker.js';
import { BRIEFING_VERSION, appendVoiceContext } from './voice-context.js';
import { describeAttached, resolveAttachment, writeChunk } from './attachments.js';
import { mkdirSync } from 'node:fs';
import { isTaskRef } from '../shared/machine-ref.js';
import { readBudgetLeft, type TaskInfo } from '../shared/tasks.js';
import { toCrewArgv } from '../crew/commands.js';
import { spawnRunner, type CrewRunner } from '../crew/adapter.js';
import {
	BUDGET_STOP_SUMMARY,
	TASK_ENV,
	TASK_HOOK_COMMANDS,
	addCostTotal,
	buildTaskOrientation,
	createTaskHooks,
	readRunSpent,
	spawnCrewHook,
	startRunSpend,
	type RunSpend,
	type SpawnCrew,
} from './task-run.js';

const log = createLogger('sessions');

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
	emit: (observation) => {
		const next = store.dispatch(observation);

		// Said already in the session's own line: Voice OS did not ask it again (see asks.ts).
		if (
			observation.type === 'ask_opened' &&
			next.sessions[observation.ask.ref]?.askedByLine === observation.ask.id
		) {
			log.info('ask not read: the session asked it', {
				ref: observation.ask.ref,
				kind: observation.ask.kind,
			});
		}
	},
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
	claudeBin?: string;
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
}

// A release crew refused is tried again after these waits; still refused, the next start of that
// task releases first.
const RELEASE_RETRY_MS = [1_000, 4_000, 15_000];

interface PrepareTaskParams {
	ref: string;
	generation: number;
	env: Record<string, string | undefined>;
	costTotal: number;
	isIdle: boolean;
}

interface TaskRun {
	// What this run cost so far, read off the SDK's running totals: written as crew's --spent-run.
	spend: RunSpend;
}

const crewFailed = (error: unknown) => ({ code: -1, stdout: '', stderr: String(error) });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const parseTask = (stdout: string): TaskInfo | null => {
	try {
		const parsed = JSON.parse(stdout) as unknown;

		return typeof parsed === 'object' && parsed !== null && 'n' in parsed
			? (parsed as TaskInfo)
			: null;
	} catch {
		return null;
	}
};

const crewReason = (stderr: string, code: number): string =>
	stderr.trim().replace(/^Error:\s*/, '') || `crew exited ${code}`;

export class SessionManager {
	// Owns processes, never state: every change it observes goes back through emit.
	private workers = new Map<string, Worker>();
	private pendingStarts = new Map<string, number>();
	// Each session's mode, from the main: what its worker starts in.
	private modes = new Map<string, SdkMode>();
	private generation = 0;
	// Each running task's spend this run, by ref.
	private taskRuns = new Map<string, TaskRun>();
	// The newest start of each task: only it may release the task's claim.
	private latestStarts = new Map<string, number>();
	// Each task's crew calls, one after another: a claim, its spends, its release, in the order made.
	private crewChains = new Map<string, Promise<void>>();
	// Tasks whose release crew kept refusing: their next start releases first.
	private unreleased = new Set<string>();
	// A task holds its claim only while it works: each live task's turns sent and not yet ended,
	// released (crew task stop --idle) when none is left, claimed again by the next words.
	private openTurns = new Map<string, number>();
	// Live task workers waiting for words with no claim, and the conversation's total when they
	// were released: where the next run counts its spend from.
	private idleTasks = new Map<string, number>();
	// A claim on its way for words sent to an idle task: every send meanwhile goes after it.
	private claims = new Map<string, Promise<boolean>>();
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
				return this.workers.get(effect.ref)?.interrupt(effect.reason);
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

	// A task takes words only under a claim: an idle one claims a new run first (crew refusing it at a
	// limit stops it), and words sent meanwhile wait behind that claim, in order.
	private send(effect: Extract<Effect, { type: 'worker_send' }>): void | Promise<void> {
		const { ref } = effect;
		const worker = this.workers.get(ref);

		if (!worker) {
			return;
		}

		const deliver = () => worker.send(effect.text, this.noteFor(effect));

		if (!isTaskRef(ref)) {
			return deliver();
		}

		this.openTurns.set(ref, (this.openTurns.get(ref) ?? 0) + 1);

		const idleTotal = this.idleTasks.get(ref);

		if (idleTotal !== undefined) {
			this.idleTasks.delete(ref);
			this.claims.set(ref, this.reclaim(ref, worker, idleTotal));
		}

		const claim = this.claims.get(ref);

		if (!claim) {
			return deliver();
		}

		return claim.then((isClaimed) => {
			if (isClaimed && this.workers.get(ref) === worker) {
				deliver();
			}
		});
	}

	private async reclaim(ref: string, worker: Worker, costTotal: number): Promise<boolean> {
		const info = await this.claimTask(ref, this.latestStarts.get(ref) ?? 0, costTotal);

		if (this.claims.get(ref)) {
			this.claims.delete(ref);
		}

		// Refused (a limit, a run elsewhere): the words do not run, and the session stops saying why.
		if (!info && this.workers.get(ref) === worker) {
			this.stop(ref);
		}

		return info !== null;
	}

	// A task's turn ended: with none left open, the claim goes until the next words.
	private turnEnded(ref: string, costUsd: number): void {
		const open = Math.max(0, (this.openTurns.get(ref) ?? 0) - 1);

		this.openTurns.set(ref, open);

		if (open > 0 || this.idleTasks.has(ref) || this.claims.has(ref) || !this.workers.has(ref)) {
			return;
		}

		const total = this.taskRuns.get(ref)?.spend.last ?? costUsd;

		log.info('task idle: claim released', { ref });
		this.idleTasks.set(ref, total);
		void this.releaseTask(ref, { isIdle: true });
	}

	// The words' note and where their files are on this machine, read ahead of the words.
	private noteFor({ ref, note, attachments }: Extract<Effect, { type: 'worker_send' }>) {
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

	stopAll(): void {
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

		if (!readSession(ref) || this.workers.has(ref) || this.pendingStarts.has(ref)) {
			return;
		}

		// The generation per ref lets a stop during the orientation wait win, and stops a twin spawn.
		const generation = ++this.generation;

		this.pendingStarts.set(ref, generation);

		if (isTaskRef(ref)) {
			this.latestStarts.set(ref, generation);
		}

		const env = buildWorkerEnv({
			base: process.env,
			ref,
			home,
			shouldKeepApiKey: this.options.shouldKeepApiKey ?? false,
		});
		const record = loadRegistry(registryFile)[ref];
		const resumeId = record?.sessionId ?? null;
		const orientation = await this.loadOrientation(ref);
		const task = isTaskRef(ref)
			? await this.prepareTask({ ref, generation, env, costTotal: record?.costTotal ?? 0, isIdle })
			: null;

		if (this.pendingStarts.get(ref) !== generation) {
			log.info('start cancelled while preparing', { ref });

			if (task) {
				this.releaseIfLatest(ref, generation);
			}

			return;
		}

		this.pendingStarts.delete(ref);

		const session = readSession(ref);

		if (!session || session.status === 'stopped' || task === false) {
			if (task) {
				this.releaseIfLatest(ref, generation);
			}

			return;
		}

		const budgetLeft = task ? readBudgetLeft(task.info) : null;
		const taskOrientation = task
			? buildTaskOrientation({ ref, id: task.info.id, isRepoless: Boolean(session.isRepoless) })
			: '';
		// A task works in its own copy, never the real checkouts: crew made it before Claude starts.
		const cwd = task ? task.workdir : session.cwd;
		const worker = new Worker({
			ref,
			cwd,
			dirs: session.dirs,
			...(this.options.mediaDir ? { mediaDir: this.options.mediaDir } : {}),
			isPinned: session.isPinned,
			// Even without crew's orientation, a session must know it is driven by voice.
			orientation: appendVoiceContext([orientation, taskOrientation].filter(Boolean).join('\n\n')),
			resumeId,
			env,
			permissions: this.permissions,
			emit: (observation) => {
				if (observation.type === 'worker_exited' && this.workers.get(ref) === worker) {
					this.workers.delete(ref);
					this.ended(ref);
				}

				if (observation.type === 'turn_ended') {
					this.recordSpend(ref, observation.costUsd);
				}

				this.options.emit(observation);

				// Claude Code stopped the run at the task's budget: the developer decides what next.
				if (observation.type === 'turn_ended' && observation.isBudgetSpent && task) {
					this.stopForBudget(ref);
				} else if (observation.type === 'turn_ended' && task) {
					this.turnEnded(ref, observation.costUsd);
				}
			},
			onSessionId: (sessionId) =>
				recordSession({ file: registryFile, ref, sessionId, briefing: BRIEFING_VERSION }),
			briefing: {
				pending: Boolean(resumeId) && record?.briefing !== BRIEFING_VERSION,
				onBriefed: () => markBriefed(registryFile, ref, BRIEFING_VERSION),
			},
			onResumeFailed: () => forgetSession(registryFile, ref),
			runQuery: this.options.runQuery,
			model: this.options.model,
			// A task's budget is crew's: what is left of it caps this run (never 0: refused above).
			maxBudgetUsd: budgetLeft ?? this.options.maxBudgetUsd,
			...(task
				? {
						hooks: createTaskHooks({
							ref,
							env,
							...(this.options.spawnHook ? { spawn: this.options.spawnHook } : {}),
						}),
					}
				: {}),
			permissionMode: this.modes.get(ref) ?? 'auto',
			claudeBin: this.options.claudeBin,
			// The setup session lives in Set up's chat, out of the other sessions' reach.
			...(session.isPinned
				? {}
				: {
						peerServer: () =>
							this.peers.serverFor(
								ref,
								{ cwd, dirs: session.dirs },
								task ? { ref, runCrew: this.crew } : undefined,
							),
					}),
		});

		this.workers.set(ref, worker);

		// Started with nothing to say: no claim until its first words.
		if (task?.isIdle) {
			this.idleTasks.set(ref, record?.costTotal ?? 0);
		}

		worker.start();
	}

	private stop(ref: string): void {
		const wasPending = this.pendingStarts.delete(ref);
		const worker = this.workers.get(ref);

		if (!worker) {
			// Nothing runs and no start will release it: a claim left behind is released all the same,
			// and whoever waits for the release (a close) hears of it.
			if (!wasPending && isTaskRef(ref)) {
				void this.releaseTask(ref);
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

	// A task's crew calls run one after another, in the order they were made: a stale claim's answer
	// never lands after a newer run's spend, and the final spend lands before the stop.
	private queueCrew<T>(ref: string, job: () => Promise<T>): Promise<T> {
		const chained = (this.crewChains.get(ref) ?? Promise.resolve()).then(job);

		this.crewChains.set(
			ref,
			chained.then(
				() => undefined,
				() => undefined,
			),
		);

		return chained;
	}

	private runCrewArgs(args: string[]) {
		return this.crew(args).catch(crewFailed);
	}

	// Before its Claude starts: crew's claim on the run (refused at a limit or a live run elsewhere),
	// then the folder it works in. Either failing, it never starts and the page says why. false: not
	// started.
	private async prepareTask({
		ref,
		generation,
		env,
		costTotal,
		isIdle,
	}: PrepareTaskParams): Promise<{ info: TaskInfo; workdir: string; isIdle: boolean } | false> {
		// An idle start only reads the task: the claim comes with its first words.
		const info = isIdle
			? await this.readTask(ref)
			: await this.claimTask(ref, generation, costTotal);

		if (!info) {
			return false;
		}

		const refuse = (reason: string): false => {
			log.info('task not started', { ref, reason });
			this.options.emit({ type: 'task_start_refused', ref, reason });

			if (!isIdle) {
				this.releaseIfLatest(ref, generation);
			}

			return false;
		};

		// readBudgetLeft's 0 is a budget with nothing left, never "no cap".
		if (readBudgetLeft(info) === 0) {
			return refuse('its budget is spent — raise it with crew task set --budget');
		}

		const workdir = await this.queueCrew(ref, () => this.openWorkdir(ref, env));

		return workdir.ok ? { info, workdir: workdir.path, isIdle } : refuse(workdir.reason);
	}

	// The task as crew keeps it, with no claim; null (said on the page) when crew cannot read it.
	private readTask(ref: string): Promise<TaskInfo | null> {
		return this.queueCrew(ref, async () => {
			const result = await this.runCrewArgs(['task', 'show', ref, '--json']);
			const task = result.code === 0 ? parseTask(result.stdout) : null;

			if (!task) {
				const reason =
					result.code === 0 ? 'crew answered nothing' : crewReason(result.stderr, result.code);

				log.info('task not started', { ref, reason });
				this.options.emit({ type: 'task_start_refused', ref, reason });
			}

			return task;
		});
	}

	// crew's claim on a task's run. The task as crew returned it; null when refused.
	private claimTask(ref: string, generation: number, costTotal: number): Promise<TaskInfo | null> {
		const owner = this.options.ownerPid ?? process.pid;

		return this.queueCrew(ref, async () => {
			// A release crew refused earlier: the claim it left (this process's) goes first.
			if (this.unreleased.has(ref)) {
				const released = await this.runCrewArgs(toCrewArgv({ type: 'task_stop', ref }));

				if (released.code === 0) {
					this.unreleased.delete(ref);
				}
			}

			const result = await this.runCrewArgs([
				...toCrewArgv({ type: 'task_start', ref, owner }),
				'--json',
			]);
			const task = result.code === 0 ? parseTask(result.stdout) : null;

			this.options.onTasksChanged?.();

			if (!task) {
				const reason =
					result.code === 0 ? 'crew answered nothing' : crewReason(result.stderr, result.code);

				log.info('task not started', { ref, reason });
				this.options.emit({ type: 'task_start_refused', ref, reason });

				return null;
			}

			log.info('task claimed', { ref, owner });

			// Only the newest start keeps a run record: a stale one never replaces it. A resumed
			// conversation's totals start from what it had spent before this run.
			if (this.latestStarts.get(ref) === generation) {
				this.taskRuns.set(ref, { spend: startRunSpend(costTotal) });
			}

			return task;
		});
	}

	// The folder crew gives the task (its scratch copy; a repo-less workstream's own folder), asked
	// the way its WorktreeCreate hook asks, so the hook answers the same folder later.
	private async openWorkdir(
		ref: string,
		env: Record<string, string | undefined>,
	): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
		const spawn = this.options.spawnHook ?? spawnCrewHook;
		const result = await spawn([...TASK_HOOK_COMMANDS.WorktreeCreate], {
			stdin: '{}',
			env: { ...env, [TASK_ENV]: ref },
		}).catch(crewFailed);
		const path = result.code === 0 ? result.stdout.trim() : '';

		if (!path) {
			return {
				ok: false,
				reason: `crew could not make its copy: ${crewReason(result.stderr, result.code)}`,
			};
		}

		// A folder workstream's folder may be new.
		try {
			mkdirSync(path, { recursive: true });
		} catch (error) {
			log.warn('task folder not made', { ref, error: String(error) });
		}

		log.info('task folder', { ref, path });

		return { ok: true, path };
	}

	private recordSpend(ref: string, costUsd: number): void {
		const run = this.taskRuns.get(ref);

		if (!run) {
			return;
		}

		const before = readRunSpent(run.spend);

		run.spend = addCostTotal(run.spend, costUsd);

		// Where the next run of this conversation starts counting from.
		if (costUsd > 0) {
			recordCostTotal(this.options.registryFile, ref, costUsd);
		}

		const spent = readRunSpent(run.spend);

		if (spent === before) {
			return;
		}

		void this.queueCrew(ref, async () => {
			const result = await this.runCrewArgs(
				toCrewArgv({ type: 'task_set', ref, spent_run: spent }),
			);

			if (result.code !== 0) {
				log.warn('task spend not saved', { ref, reason: crewReason(result.stderr, result.code) });
			}
		});
	}

	// Claude Code stopped the run at what was left of the budget: Needs you, saying so, then stopped
	// (which releases the claim, its spend first).
	private stopForBudget(ref: string): void {
		log.info('task stopped at its budget', { ref });
		void this.queueCrew(ref, async () => {
			const result = await this.runCrewArgs(
				toCrewArgv({ type: 'task_set', ref, status: 'needs_you', summary: BUDGET_STOP_SUMMARY }),
			);

			if (result.code !== 0) {
				log.warn('task status not saved', { ref, reason: crewReason(result.stderr, result.code) });
			}
		});
		this.options.emit({ type: 'session_notice', ref, text: BUDGET_STOP_SUMMARY });
		this.stop(ref);
	}

	private releaseIfLatest(ref: string, generation: number): void {
		if (this.latestStarts.get(ref) === generation) {
			void this.releaseTask(ref);
		} else {
			log.info('stale start: the newer run keeps the claim', { ref });
		}
	}

	// crew task stop, after every spend already queued; retried while crew refuses it. task_released
	// tells the main it is done (a close waits for it).
	private releaseTask(ref: string, { isIdle = false }: { isIdle?: boolean } = {}): Promise<void> {
		this.taskRuns.delete(ref);

		return this.queueCrew(ref, async () => {
			const waits = this.options.releaseRetryMs ?? RELEASE_RETRY_MS;

			for (let attempt = 0; ; attempt++) {
				const result = await this.runCrewArgs(
					toCrewArgv({ type: 'task_stop', ref, ...(isIdle ? { idle: true as const } : {}) }),
				);

				if (result.code === 0) {
					this.unreleased.delete(ref);
					break;
				}

				const reason = crewReason(result.stderr, result.code);
				const wait = waits[attempt];

				if (wait === undefined) {
					log.warn('task not released', { ref, reason, attempts: attempt + 1 });
					this.unreleased.add(ref);
					break;
				}

				log.info('task release refused, retrying', { ref, reason, wait });
				await sleep(wait);
			}

			this.options.onTasksChanged?.();
			this.options.emit({ type: 'task_released', ref });
		});
	}

	// Stopped or exited, it waits on no other session any more, and its secret copies go.
	private ended(ref: string): void {
		this.peers.settleRef(ref, 'The session ended.');

		if (isTaskRef(ref)) {
			this.openTurns.delete(ref);
			this.idleTasks.delete(ref);
			this.claims.delete(ref);
			void this.releaseTask(ref);
		}

		if (this.options.secretsDir) {
			removeSessionSecrets(this.options.secretsDir, ref);
		}
	}
}
