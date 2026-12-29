import { mkdirSync } from 'node:fs';
import type { CrewRunner } from '../crew/adapter.js';
import { createLogger } from '../log.js';
import {
	PIECES_PROMPT,
	type PastJob,
	type Piece,
	buildPiecesRequest,
	partExchanges,
	readConversation,
	sortPart,
} from './past.js';
import { type PauseReason, type SonnetOptions, askSonnet } from './sonnet.js';
import {
	WRITE_UP_PROMPT,
	buildWriteUpRequest,
	parseDue,
	readWriteUp,
	type WriteUpJob,
} from './write-up.js';

const log = createLogger('changelog');

const LOOK_EVERY_MS = 30_000;
const CREW_TIMEOUT_MS = 30_000;
const AT_ONCE = 2;
// Claude refused altogether: all writing waits, longer each time
const PAUSE_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
// One entry's write-up did not come out: that entry waits, longer each time, and the others go on
const ENTRY_WAIT_MS = [10 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];
// An earlier conversation that does not come out twice is left out
const PAST_TRIES = 2;
// crew's exit codes (cmd_changelog.go): the workstream is gone, or the entry changed meanwhile
const GONE_CODE = 3;
const STALE_CODE = 4;

export interface ChangelogWriterOptions extends SonnetOptions {
	run: CrewRunner;
	// An entry of this workstream reads differently now
	onWritten?: (ref: string) => void;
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
	private pastFailures = new Map<string, number>();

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
		// One earlier conversation, then what is due again: what it came to, and today's work, go first
		while (await this.writeOnce()) {
			// Nothing between them
		}
	}

	/** Whether an earlier conversation was read, so that there is more to do at once. */
	private async writeOnce(): Promise<boolean> {
		if (
			this.abort.signal.aborted ||
			this.now() < this.pausedUntil ||
			this.options.findClaude() === null
		) {
			return false;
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

			return false;
		}

		this.isDueRefused = false;

		const { writeUps, past } = parseDue(stdout);
		const jobs = writeUps.filter(
			(job) => (this.entryWaits.get(keyOf(job))?.until ?? 0) <= this.now(),
		);

		await Promise.all(Array.from({ length: AT_ONCE }, () => this.work(jobs)));

		const [next] = past;

		return (
			next !== undefined &&
			!this.abort.signal.aborted &&
			this.now() >= this.pausedUntil &&
			(await this.readPast(next))
		);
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
		const asked = await askSonnet(this.options, {
			systemPrompt: WRITE_UP_PROMPT,
			prompt: buildWriteUpRequest(job),
			about: { ref, n },
			signal: this.abort.signal,
		});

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

	private async readPast(job: PastJob): Promise<boolean> {
		const { ref, conversation } = job;
		const startedAt = this.now();
		const pieces = await this.sortPast(job);

		// Claude refused, which says nothing of this conversation
		if (this.abort.signal.aborted || this.now() < this.pausedUntil) {
			return false;
		}

		if (!pieces) {
			const failures = (this.pastFailures.get(conversation) ?? 0) + 1;

			this.pastFailures.set(conversation, failures);

			// Tried again at the next look; then left out, so that the others get their turn
			if (failures < PAST_TRIES) {
				return false;
			}
		}

		const { code, stderr } = await this.options.run(['changelog', '_import', ref], {
			stdin: JSON.stringify({ conversation, failed: pieces === null, pieces: pieces ?? [] }),
			timeoutMs: CREW_TIMEOUT_MS,
		});

		if (code !== 0) {
			// Stopped meanwhile: there may be another one to read. Any other refusal waits for the next look
			log.info('earlier conversation not taken', { ref, code, reason: stderr.split('\n')[0] });

			return code === STALE_CODE;
		}

		this.pastFailures.delete(conversation);
		log.info('earlier conversation read', {
			ref,
			isRead: pieces !== null,
			pieces: pieces?.length ?? 0,
			ms: this.now() - startedAt,
		});

		return true;
	}

	/** The pieces of work in an earlier conversation; null: not now, or it cannot be read. */
	private async sortPast(job: PastJob): Promise<Piece[] | null> {
		const { ref } = job;
		const exchanges = await readConversation(job).catch((error: unknown) => {
			log.warn('earlier conversation cannot be read', { ref, error: String(error) });

			return null;
		});

		if (!exchanges) {
			return null;
		}

		let pieces: Piece[] = [];

		for (const part of partExchanges(exchanges)) {
			const asked = await askSonnet(this.options, {
				systemPrompt: PIECES_PROMPT,
				prompt: buildPiecesRequest(part, pieces),
				about: { ref, messages: part.length },
				signal: this.abort.signal,
			});

			if (this.abort.signal.aborted) {
				return null;
			}

			if (asked.kind === 'refused') {
				await this.pause(asked.reason);

				return null;
			}

			await this.resume();

			const sorted = sortPart(part, pieces, asked.text);

			if (!sorted) {
				log.warn('pieces unreadable', { ref, chars: asked.text.length });

				return null;
			}

			pieces = sorted;
		}

		return pieces;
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
