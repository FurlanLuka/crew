// A task session's side of crew: the claim on its run (held only while a turn runs, released between
// turns and claimed again by the next words), the spend each turn adds, the mark that its session is
// open (crew refuses a close meanwhile), and the release. The manager owns the workers; this owns
// every crew call a task's worker causes, one after another per task, in the order made.
import { mkdirSync } from 'node:fs';
import type { Observation } from '../shared/protocol.js';
import { readBudgetLeft, type TaskInfo } from '../shared/tasks.js';
import { toCrewArgv } from '../crew/commands.js';
import type { CrewRunResult, CrewRunner } from '../crew/adapter.js';
import { readCrewReason } from '../crew/reason.js';
import { createLogger } from '../log.js';
import { recordCostTotal } from './registry.js';
import { TASK_ENV } from './task-shell.js';
import {
	BUDGET_STOP_SUMMARY,
	TASK_HOOK_COMMANDS,
	addCostTotal,
	readRunSpent,
	spawnCrewHook,
	startRunSpend,
	type RunSpend,
	type SpawnCrew,
} from './task-run.js';

const log = createLogger('sessions');

// A release crew refused is tried again after these waits; still refused, the next start of that
// task releases first.
const RELEASE_RETRY_MS = [1_000, 4_000, 15_000];

// Said once for a refused claim: how many messages Claude never read.
export const describeNotSent = (count: number): string =>
	`Not sent: crew refused this task a claim on its run (see why above), so Claude never read ${count === 1 ? 'that message' : `those ${count} messages`}. Start it again to send ${count === 1 ? 'it' : 'them'}.`;

export interface TaskClaimsOptions {
	runCrew: CrewRunner;
	emit: (observation: Observation) => void;
	registryFile: string;
	// Stops a task's session (a claim refused at a limit, the budget spent): the manager's stop.
	stopSession: (ref: string) => void;
	// What a task's worktree hooks spawn (tests stub it).
	spawnHook?: SpawnCrew;
	// The process a task's claim names: crew reads the run as interrupted once it is gone.
	ownerPid?: number;
	// A task's record changed here (a claim, its status): the list shows it sooner.
	onTasksChanged?: () => void;
	releaseRetryMs?: number[];
}

export interface PrepareTaskParams {
	ref: string;
	generation: number;
	env: Record<string, string | undefined>;
	costTotal: number;
	isIdle: boolean;
}

export interface PreparedTask {
	info: TaskInfo;
	workdir: string;
	isIdle: boolean;
}

export type TaskReply = { ok: true; task: TaskInfo } | { ok: false; reason: string };

// crew's answer to task show|start --json: the task, or why there is none. Pure.
export const readTaskReply = (result: CrewRunResult): TaskReply => {
	if (result.code !== 0) {
		return { ok: false, reason: readCrewReason(result.stderr, result.code) };
	}

	try {
		const parsed = JSON.parse(result.stdout) as unknown;

		if (typeof parsed === 'object' && parsed !== null && 'n' in parsed) {
			return { ok: true, task: parsed as TaskInfo };
		}
	} catch {
		// Not JSON: the same as nothing.
	}

	return { ok: false, reason: 'crew answered nothing' };
};

const crewFailed = (error: unknown): CrewRunResult => ({
	code: -1,
	stdout: '',
	stderr: String(error),
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A claim on its way, and the sends waiting behind it: said together if it is refused. Its own
// object, so a late answer for an earlier session's claim never touches a newer one.
interface PendingClaim {
	isClaimed: Promise<boolean>;
	waiting: number;
}

// Where a task waiting for words with no claim takes its next run from.
interface IdleTask {
	// The conversation's total when it was released: where the next run counts its spend from.
	total: number;
	// Released between turns of a run (claimed again with --resume, no round counted), not started
	// with nothing to say.
	isResume: boolean;
}

export class TaskClaims {
	// What each running task's run cost so far, read off the SDK's running totals: crew's --spent-run.
	private spends = new Map<string, RunSpend>();
	// The newest start of each task: only it may release the task's claim.
	private latestStarts = new Map<string, number>();
	private crewChains = new Map<string, Promise<void>>();
	// The claims this manager holds, by task: the run id crew gave it (null from a crew that gives
	// none). Only these are released, and only by their id.
	private held = new Map<string, string | null>();
	// Claims whose release crew kept refusing: their next start releases them first.
	private unreleased = new Map<string, string | null>();
	// Each live task's sends Claude Code has not answered yet: released when none is left.
	private openTurns = new Map<string, number>();
	private idleTasks = new Map<string, IdleTask>();
	// Tasks whose claim crew refused again mid-session: their words never run unclaimed.
	private refused = new Set<string>();
	// Tasks whose --detached crew kept refusing: crew would refuse their close while this process
	// lives, so their next start or stop clears the mark first.
	private undetached = new Set<string>();
	// A claim on its way for words sent to an idle task: every send meanwhile goes after it.
	private claims = new Map<string, PendingClaim>();

	constructor(private options: TaskClaimsOptions) {}

	private get owner(): number {
		return this.options.ownerPid ?? process.pid;
	}

	noteStart(ref: string, generation: number): void {
		this.latestStarts.set(ref, generation);
		// A new start claims afresh: an old refusal is not its.
		this.refused.delete(ref);
	}

	// Before its Claude starts: crew's claim on the run (refused at a limit or a live run elsewhere),
	// then the folder it works in. Either failing, it never starts and the page says why. false: not
	// started.
	async prepare({
		ref,
		generation,
		env,
		costTotal,
		isIdle,
	}: PrepareTaskParams): Promise<PreparedTask | false> {
		// An idle start only reads the task: the claim comes with its first words.
		const info = isIdle
			? await this.readTask(ref)
			: await this.claimTask({ ref, generation, costTotal, isResume: false });

		if (!info) {
			return false;
		}

		const refuse = (reason: string): false => {
			this.refuseStart(ref, reason);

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

	// Its worker runs: crew marks the session open (a close waits for it), and one started with
	// nothing to say takes no claim until its first words.
	opened(ref: string, { isIdle, costTotal }: { isIdle: boolean; costTotal: number }): void {
		this.refused.delete(ref);

		if (isIdle) {
			this.idleTasks.set(ref, { total: costTotal, isResume: false });
		}

		// One try here: the first words wait behind this; a release retries it fully.
		void this.queueCrew(ref, async () => {
			await this.detachLeftover(ref, { isRetried: false });
			await this.saveTask(
				ref,
				{ type: 'task_set', ref, attached: this.owner },
				'task not marked open',
			);
		});
	}

	// A task takes words only under a claim: an idle one claims again first (crew refusing it at a
	// limit stops it), and words sent meanwhile wait behind that claim, in order.
	send(ref: string, deliver: () => void, isCurrent: () => boolean): void | Promise<void> {
		if (this.refused.has(ref)) {
			this.notSent(ref, 1);

			return;
		}

		this.openTurns.set(ref, (this.openTurns.get(ref) ?? 0) + 1);

		const idle = this.idleTasks.get(ref);

		if (idle) {
			const pending: PendingClaim = { isClaimed: Promise.resolve(false), waiting: 0 };

			this.idleTasks.delete(ref);
			pending.isClaimed = this.reclaim(ref, idle, isCurrent, pending);
			this.claims.set(ref, pending);
		}

		const claim = this.claims.get(ref);

		if (!claim) {
			return deliver();
		}

		claim.waiting++;

		return claim.isClaimed.then((isClaimed) => {
			if (isClaimed && isCurrent()) {
				deliver();
			}
		});
	}

	private async reclaim(
		ref: string,
		idle: IdleTask,
		isCurrent: () => boolean,
		pending: PendingClaim,
	): Promise<boolean> {
		const generation = this.latestStarts.get(ref);
		const info = await this.claimTask({
			ref,
			generation,
			costTotal: idle.total,
			isResume: idle.isResume,
		});
		// Still this session's claim: an earlier session's, answered late, leaves the newer one be.
		const isOwn = this.claims.get(ref) === pending;
		const isNewerStarted = this.latestStarts.get(ref) !== generation;

		if (isOwn) {
			this.claims.delete(ref);
		}

		// The session stopped while it claimed: claimed or not, the words that waited never run — said
		// so, unless a newer session of the task has the stream now.
		if (!isOwn) {
			if (!isNewerStarted) {
				this.notSent(ref, pending.waiting);
			}

			return false;
		}

		// Refused (a limit, a run elsewhere): no words run without a claim, the ones that waited for it
		// are said not sent (once), and the session stops saying why.
		if (!info) {
			this.notSent(ref, pending.waiting);
			this.refused.add(ref);
		}

		if (!info && isCurrent()) {
			this.options.stopSession(ref);
		}

		return info !== null;
	}

	// Every turn's total, the task's or not: only a task's run has a spend to keep.
	recordSpend(ref: string, costUsd: number): void {
		const run = this.spends.get(ref);

		if (!run) {
			return;
		}

		const before = readRunSpent(run);
		const next = addCostTotal(run, costUsd);

		this.spends.set(ref, next);

		// Where the next run of this conversation starts counting from.
		if (costUsd > 0) {
			recordCostTotal(this.options.registryFile, ref, costUsd);
		}

		const spent = readRunSpent(next);

		if (spent !== before) {
			void this.queueCrew(ref, () =>
				this.saveTask(ref, { type: 'task_set', ref, spent_run: spent }, 'task spend not saved'),
			);
		}
	}

	// A task's turn ended: at its budget the developer decides what next; with nothing left to answer,
	// the claim goes until the next words. One turn may answer several sends (Claude Code folds
	// queued ones in: it names them), and a send pushed but not yet read is in no count of Claude
	// Code's: ours, less what this turn answered, and Claude Code's queue must both be empty.
	turnEnded(ref: string, turn: Extract<Observation, { type: 'turn_ended' }>): void {
		if (turn.isBudgetSpent) {
			this.stopForBudget(ref);

			return;
		}

		const ours = Math.max(0, (this.openTurns.get(ref) ?? 0) - (turn.answeredSends ?? 1));

		this.openTurns.set(ref, ours);

		if (
			Math.max(ours, turn.queuedSends ?? 0) > 0 ||
			this.idleTasks.has(ref) ||
			this.claims.has(ref)
		) {
			return;
		}

		const total = this.spends.get(ref)?.last ?? turn.costUsd;

		log.info('task idle: claim released', { ref });
		this.idleTasks.set(ref, { total, isResume: true });
		void this.release(ref, { isIdle: true });
	}

	// Claude Code stopped the run at what was left of the budget: Needs you, saying so, then stopped
	// (which releases the claim, its spend first).
	private stopForBudget(ref: string): void {
		log.info('task stopped at its budget', { ref });
		void this.queueCrew(ref, () =>
			this.saveTask(
				ref,
				{ type: 'task_set', ref, status: 'needs_you', summary: BUDGET_STOP_SUMMARY },
				'task status not saved',
			),
		);
		this.options.emit({ type: 'session_notice', ref, text: BUDGET_STOP_SUMMARY });
		this.options.stopSession(ref);
	}

	// Its worker stopped or exited: the session is no longer open, then the claim goes.
	closed(ref: string): void {
		this.openTurns.delete(ref);
		this.idleTasks.delete(ref);
		this.claims.delete(ref);
		this.refused.delete(ref);
		this.undetached.add(ref);
		void this.release(ref);
	}

	// A stop with no worker here: a claim this manager left (a release crew refused) goes, and an
	// open mark it could not clear; what it never made is not its to release. Whoever waits for the
	// release (a close) hears of it either way.
	releaseLeftover(ref: string): void {
		void this.release(ref);
	}

	// Words the page shows sent that Claude never read: said on the task's stream.
	private notSent(ref: string, count: number): void {
		if (count === 0) {
			return;
		}

		log.info('words not sent: the task has no claim', { ref });
		this.options.emit({ type: 'session_notice', ref, text: describeNotSent(count) });
	}

	// crew task set --detached for a task whose session this manager closed and crew has not heard
	// of yet; retried while crew refuses it, unless the caller cannot wait.
	private async detachLeftover(
		ref: string,
		{ isRetried = true }: { isRetried?: boolean } = {},
	): Promise<void> {
		if (!this.undetached.has(ref)) {
			return;
		}

		const isDone = await this.retryCrew(
			ref,
			toCrewArgv({ type: 'task_set', ref, detached: true }),
			'task not marked closed',
			isRetried ? undefined : [],
		);

		if (isDone) {
			this.undetached.delete(ref);
		}
	}

	// One crew call, tried again after each of the waits while crew refuses it. true: it ran.
	private async retryCrew(
		ref: string,
		argv: string[],
		failure: string,
		waits = this.options.releaseRetryMs ?? RELEASE_RETRY_MS,
	): Promise<boolean> {
		for (let attempt = 0; ; attempt++) {
			const result = await this.runCrew(argv);

			if (result.code === 0) {
				return true;
			}

			const reason = readCrewReason(result.stderr, result.code);
			const wait = waits[attempt];

			if (wait === undefined) {
				log.warn(failure, { ref, reason, attempts: attempt + 1 });

				return false;
			}

			log.info(`${failure}, retrying`, { ref, reason, wait });
			await sleep(wait);
		}
	}

	releaseIfLatest(ref: string, generation: number): void {
		if (this.latestStarts.get(ref) === generation) {
			void this.release(ref);
		} else {
			log.info('stale start: the newer run keeps the claim', { ref });
		}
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

	private runCrew(args: string[]): Promise<CrewRunResult> {
		return this.options.runCrew(args).catch(crewFailed);
	}

	private async saveTask(
		ref: string,
		command: Extract<Parameters<typeof toCrewArgv>[0], { type: 'task_set' }>,
		failure: string,
	): Promise<void> {
		const result = await this.runCrew(toCrewArgv(command));

		if (result.code !== 0) {
			log.warn(failure, { ref, reason: readCrewReason(result.stderr, result.code) });
		}
	}

	private refuseStart(ref: string, reason: string): void {
		log.info('task not started', { ref, reason });
		this.options.emit({ type: 'task_start_refused', ref, reason });
	}

	// The task as crew keeps it, with no claim; null (said on the page) when crew cannot read it.
	private readTask(ref: string): Promise<TaskInfo | null> {
		return this.queueCrew(ref, async () => {
			const reply = readTaskReply(await this.runCrew(['task', 'show', ref, '--json']));

			if (!reply.ok) {
				this.refuseStart(ref, reply.reason);
			}

			return reply.ok ? reply.task : null;
		});
	}

	// crew's claim on a task's run. The task as crew returned it; null when refused.
	private claimTask({
		ref,
		generation,
		costTotal,
		isResume,
	}: {
		ref: string;
		// The start this claim is for: a newer start's session never hears an older claim's refusal.
		generation: number | undefined;
		costTotal: number;
		isResume: boolean;
	}): Promise<TaskInfo | null> {
		const owner = this.owner;

		return this.queueCrew(ref, async () => {
			// A release crew refused earlier: the claim it left (this process's) goes first.
			if (this.unreleased.has(ref)) {
				const released = await this.runCrew(this.stopArgv(ref, this.unreleased.get(ref) ?? null));

				if (released.code === 0) {
					this.unreleased.delete(ref);
				}
			}

			const reply = readTaskReply(
				await this.runCrew([
					...toCrewArgv({
						type: 'task_start',
						ref,
						owner,
						...(isResume ? { resume: true as const } : {}),
					}),
					'--json',
				]),
			);

			this.options.onTasksChanged?.();

			if (!reply.ok) {
				if (this.latestStarts.get(ref) === generation) {
					this.refuseStart(ref, reply.reason);
				} else {
					log.info('stale claim refused', { ref, reason: reply.reason });
				}

				return null;
			}

			log.info('task claimed', { ref, owner, isResume });
			this.held.set(ref, reply.task.run?.id ?? null);

			// Only the newest start keeps a run record: a stale one never replaces it. A resumed
			// conversation's totals start from what it had spent before this run.
			if (this.latestStarts.get(ref) === generation) {
				this.spends.set(ref, startRunSpend(costTotal));
			}

			return reply.task;
		});
	}

	private stopArgv(ref: string, run: string | null, isIdle = false): string[] {
		return toCrewArgv({
			type: 'task_stop',
			ref,
			...(isIdle ? { idle: true as const } : {}),
			...(run ? { run } : {}),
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

		// Refused, never started in the workstream's folder instead: a task stays off the real checkouts.
		if (!path) {
			return {
				ok: false,
				reason: `crew could not make its copy: ${readCrewReason(result.stderr, result.code)}`,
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

	// crew task stop of the claim this manager holds, by its run id, after every spend already
	// queued; retried while crew refuses it. Once the worker is gone (not an idle release between
	// turns), its open mark goes first, and task_released tells the main it is done: a close waits
	// for it, a claim held here or not.
	private release(ref: string, { isIdle = false }: { isIdle?: boolean } = {}): Promise<void> {
		this.spends.delete(ref);

		return this.queueCrew(ref, async () => {
			if (!isIdle) {
				await this.detachLeftover(ref);
			}

			const isHeld = this.held.has(ref) || this.unreleased.has(ref);
			const run = this.held.get(ref) ?? this.unreleased.get(ref) ?? null;

			this.held.delete(ref);

			if (isHeld) {
				const isDone = await this.retryCrew(
					ref,
					this.stopArgv(ref, run, isIdle),
					'task not released',
				);

				if (isDone) {
					this.unreleased.delete(ref);
				} else {
					this.unreleased.set(ref, run);
				}

				this.options.onTasksChanged?.();
			}

			if (!isIdle) {
				this.options.emit({ type: 'task_released', ref });
			}
		});
	}
}
