import { mkdirSync } from 'node:fs';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import type { CrewRunner } from '../crew/adapter.js';
import { createLogger } from '../log.js';
import {
	WRITE_UP_PROMPT,
	buildWriteUpRequest,
	parseJobs,
	readWriteUp,
	type WriteUpJob,
} from './write-up.js';

const log = createLogger('changelog');

const MODEL = 'claude-sonnet-5-6';
const LOOK_EVERY_MS = 30_000;
const CREW_TIMEOUT_MS = 30_000;
const WRITE_UP_TIMEOUT_MS = 3 * 60_000;
const AT_ONCE = 2;
// Claude refused altogether: all writing waits, longer each time
const PAUSE_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
// One entry's write-up did not come out: that entry waits, longer each time, and the others go on
const ENTRY_WAIT_MS = [10 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];
// crew's exit codes (cmd_changelog.go): the workstream is gone, or the entry changed meanwhile
const GONE_CODE = 3;
const STALE_CODE = 4;

type PauseReason = 'limit' | 'login' | 'error';

type Asked = { kind: 'answered'; text: string } | { kind: 'refused'; reason: PauseReason };

const LOGIN_ERRORS = new Set([
	'authentication_failed',
	'oauth_org_not_allowed',
	'account_on_hold',
	'verification_required',
]);
const LIMIT_ERRORS = new Set(['rate_limit', 'billing_error']);

const reasonOf = (error: unknown): PauseReason => {
	if (typeof error !== 'string') {
		return 'error';
	}

	if (LOGIN_ERRORS.has(error)) {
		return 'login';
	}

	return LIMIT_ERRORS.has(error) ? 'limit' : 'error';
};

export interface ChangelogWriterOptions {
	run: CrewRunner;
	// A session's own environment: the developer's Claude login, never an API key
	env: Record<string, string | undefined>;
	// null: no Claude Code on this machine
	findClaude: () => string | null | undefined;
	// An empty folder to run in: no project's instructions reach the model
	dir: string;
	// An entry of this workstream reads differently now
	onWritten?: (ref: string) => void;
	runQuery?: typeof sdkQuery;
	now?: () => number;
}

/**
 * Sums up changelog entries with Claude Sonnet, when crew says one is due. Without Claude everything
 * is still recorded: summaries wait, and the page says why.
 */
export class ChangelogWriter {
	private readonly now: () => number;
	private timer: ReturnType<typeof setInterval> | null = null;
	private abort = new AbortController();
	private looking: Promise<void> | null = null;
	private pausedUntil = 0;
	private pauses = 0;
	private failures = 0;
	// Unknown at first: a pause an earlier run left is cleared by the first write-up
	private pausedFor: PauseReason | 'unknown' | null = 'unknown';
	private entryWaits = new Map<string, { until: number; failures: number }>();
	private isDueRefused = false;

	constructor(private readonly options: ChangelogWriterOptions) {
		this.now = options.now ?? Date.now;
	}

	start(): void {
		mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
		this.timer ??= setInterval(() => void this.look(), LOOK_EVERY_MS);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}

		this.abort.abort();
	}

	/** One look at what is due; a second call joins the one under way. */
	look(): Promise<void> {
		this.looking ??= this.writeDue()
			.catch((error: unknown) => log.warn('write-ups not made', { error: String(error) }))
			.finally(() => {
				this.looking = null;
			});

		return this.looking;
	}

	private async writeDue(): Promise<void> {
		if (this.now() < this.pausedUntil || this.options.findClaude() === null) {
			return;
		}

		const { code, stdout, stderr } = await this.options.run(['changelog', '_due'], {
			timeoutMs: CREW_TIMEOUT_MS,
		});

		if (code !== 0) {
			// Every 30 seconds the same: said once
			if (!this.isDueRefused) {
				log.warn('what is due cannot be read', { reason: stderr.trim().split('\n')[0] });
			}

			this.isDueRefused = true;

			return;
		}

		this.isDueRefused = false;

		const jobs = parseJobs(stdout).filter(
			(job) => (this.entryWaits.get(keyOf(job))?.until ?? 0) <= this.now(),
		);

		await Promise.all(Array.from({ length: AT_ONCE }, () => this.work(jobs)));
	}

	private async work(jobs: WriteUpJob[]): Promise<void> {
		for (let job = jobs.shift(); job; job = jobs.shift()) {
			if (this.abort.signal.aborted || this.now() < this.pausedUntil) {
				return;
			}

			await this.write(job);
		}
	}

	private async write(job: WriteUpJob): Promise<void> {
		const { ref, n } = job;
		const startedAt = this.now();
		const asked = await this.ask(job);

		if (this.abort.signal.aborted) {
			return;
		}

		if (asked.kind === 'refused') {
			await this.refused(job, asked.reason);

			return;
		}

		const writeUp = readWriteUp(job, asked.text);

		if (!writeUp) {
			log.warn('write-up unreadable', { ref, n, chars: asked.text.length });
			this.holdBack(job);

			return;
		}

		await this.resume();

		const { code, stderr } = await this.options.run(['changelog', '_write', ref, String(n)], {
			stdin: JSON.stringify(writeUp),
			timeoutMs: CREW_TIMEOUT_MS,
		});

		if (code !== 0) {
			log.info('write-up not taken', { ref, n, code, reason: stderr.trim().split('\n')[0] });

			if (code === STALE_CODE) {
				// Corrected meanwhile: read again as it is now, but not over and over
				this.entryWaits.set(keyOf(job), { until: this.now() + LOOK_EVERY_MS, failures: 0 });
			} else if (code !== GONE_CODE) {
				this.holdBack(job);
			}

			return;
		}

		this.entryWaits.delete(keyOf(job));
		log.info('written up', {
			ref,
			n,
			items: job.items.length,
			steps: writeUp.steps.length,
			closing: job.closing,
			ms: this.now() - startedAt,
		});
		this.options.onWritten?.(ref);
	}

	private async ask(job: WriteUpJob): Promise<Asked> {
		const abort = new AbortController();
		const stop = () => abort.abort();
		const timer = setTimeout(stop, WRITE_UP_TIMEOUT_MS);
		const claudeBin = this.options.findClaude();
		let error: unknown;

		this.abort.signal.addEventListener('abort', stop, { once: true });

		try {
			const answers = (this.options.runQuery ?? sdkQuery)({
				prompt: buildWriteUpRequest(job),
				options: {
					abortController: abort,
					model: MODEL,
					effort: 'medium',
					systemPrompt: WRITE_UP_PROMPT,
					// It only reads what it is given: no tools, no settings, no servers, nothing kept
					tools: [],
					settingSources: [],
					strictMcpConfig: true,
					persistSession: false,
					maxTurns: 1,
					cwd: this.options.dir,
					env: this.options.env,
					...(claudeBin ? { pathToClaudeCodeExecutable: claudeBin } : {}),
				},
			});

			for await (const message of answers) {
				if (message.type === 'assistant' && message.error) {
					error = message.error;
				}

				if (message.type === 'result' && message.subtype === 'success' && !message.is_error) {
					return { kind: 'answered', text: message.result };
				}
			}
		} catch (thrown) {
			// The SDK ends a refused run by throwing; what Claude Code said before it is the reason
			log.warn('write-up failed', { ref: job.ref, n: job.n, error: String(thrown).slice(0, 200) });
		} finally {
			clearTimeout(timer);
			this.abort.signal.removeEventListener('abort', stop);
		}

		return { kind: 'refused', reason: reasonOf(error) };
	}

	// A limit or a login stops every write-up. Anything else may be this one entry's: it waits alone,
	// until a second one in a row says it is not.
	private async refused(job: WriteUpJob, reason: PauseReason): Promise<void> {
		if (reason === 'error') {
			this.failures++;
			this.holdBack(job);
		}

		if (reason !== 'error' || this.failures > 1) {
			await this.pause(reason);
		}
	}

	private holdBack(job: WriteUpJob): void {
		const failures = this.entryWaits.get(keyOf(job))?.failures ?? 0;
		const waitMs = ENTRY_WAIT_MS[Math.min(failures, ENTRY_WAIT_MS.length - 1)] as number;

		this.entryWaits.set(keyOf(job), { until: this.now() + waitMs, failures: failures + 1 });
	}

	private async pause(reason: PauseReason): Promise<void> {
		// Two at once are refused together: one pause
		if (this.now() < this.pausedUntil) {
			return;
		}

		const waitMs = PAUSE_MS[Math.min(this.pauses, PAUSE_MS.length - 1)] as number;

		this.pauses++;
		this.pausedUntil = this.now() + waitMs;
		log.warn('write-ups paused', { reason, waitMs });

		if (this.pausedFor !== reason) {
			this.pausedFor = reason;
			await this.options.run(['changelog', '_paused', reason], { timeoutMs: CREW_TIMEOUT_MS });
		}
	}

	private async resume(): Promise<void> {
		this.pauses = 0;
		this.failures = 0;

		if (this.pausedFor !== null) {
			this.pausedFor = null;
			await this.options.run(['changelog', '_paused'], { timeoutMs: CREW_TIMEOUT_MS });
		}
	}
}

const keyOf = ({ ref, n }: WriteUpJob): string => `${ref} ${n}`;
