import { mkdirSync } from 'node:fs';
import type { CrewRunner } from '../crew/adapter.js';
import { createLogger } from '../log.js';
import { GONE_CODE, STALE_CODE } from './crew-codes.js';
import {
	PIECES_PROMPT,
	type Exchange,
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
// An earlier conversation that does not come out twice is left out, so that the others get their turn
const PAST_TRIES = 2;
// Refused each time, with no word from Claude about anything else: it may be Claude and not this one
const PAST_REFUSED_TRIES = 5;
const PAST_WAIT_MS = 5 * 60_000;

// An earlier conversation on its way through the model, part by part: a limit halfway costs none of it
interface Reading {
	// null: its file was not read yet
	parts: Exchange[][] | null;
	pieces: Piece[];
	// Of the part it is at: answers that could not be read, and questions Claude refused
	failures: number;
	refused: number;
	// How much Claude had answered at the first of those refusals
	answersThen: number;
	isGivenUp: boolean;
	// How often crew did not take what it came to
	notTaken: number;
	until: number;
}

type PartOutcome = 'sorted' | 'failed' | 'refused' | 'unreadable' | 'waiting';

const createReading = (): Reading => ({
	parts: null,
	pieces: [],
	failures: 0,
	refused: 0,
	answersThen: 0,
	isGivenUp: false,
	notTaken: 0,
	until: 0,
});

const growingWait = (failures: number): number =>
	ENTRY_WAIT_MS[Math.min(failures, ENTRY_WAIT_MS.length - 1)] as number;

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
	// The job Claude last failed on, no other answered since
	private failedLast: string | null = null;
	// What Claude has answered since the start
	private answers = 0;
	// Unknown at first: a pause an earlier run left is cleared by the first look
	private pausedFor: PauseReason | 'missing' | 'unknown' | null = 'unknown';
	private entryWaits = new Map<string, { until: number; failures: number }>();
	private isDueRefused = false;
	private readings = new Map<string, Reading>();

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
		if (this.options.findClaude() === null) {
			await this.tellPaused('missing');

			return;
		}

		if (this.pausedFor === 'missing' || this.pausedFor === 'unknown') {
			await this.tellPaused(null);
		}

		// A part of an earlier conversation, then what is due again: today's work goes first
		while (this.canWrite() && (await this.writeOnce())) {
			// Nothing between them
		}
	}

	private canWrite(): boolean {
		return (
			!this.abort.signal.aborted &&
			this.now() >= this.pausedUntil &&
			this.options.findClaude() !== null
		);
	}

	/** Whether there may be more to do at once: only earlier conversations make it so. */
	private async writeOnce(): Promise<boolean> {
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

		const { writeUps, past, unreadable } = parseDue(stdout);
		const jobs = writeUps.filter(
			(job) => (this.entryWaits.get(keyOf(job))?.until ?? 0) <= this.now(),
		);

		await Promise.all(Array.from({ length: AT_ONCE }, () => this.work(jobs)));

		// One no longer handed out was stopped, unless crew could not look: what was read of it goes
		const wanted = new Set(past.map(pastKeyOf));

		for (const key of this.readings.keys()) {
			if (!wanted.has(key) && !unreadable.some((ref) => isOf(ref, key))) {
				this.readings.delete(key);
			}
		}

		const next = past.find((job) => (this.readings.get(pastKeyOf(job))?.until ?? 0) <= this.now());

		if (!next || !this.canWrite()) {
			return false;
		}

		const reading = this.readings.get(pastKeyOf(next)) ?? createReading();

		this.readings.set(pastKeyOf(next), reading);
		await this.readPast(next, reading);

		return true;
	}

	private async work(jobs: WriteUpJob[]): Promise<void> {
		for (let job = jobs.shift(); job; job = jobs.shift()) {
			if (!this.canWrite()) {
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

		await this.noteAnswer();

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

	/** A part of an earlier conversation, and after the last one its pieces for crew. */
	private async readPast(job: PastJob, reading: Reading): Promise<void> {
		// Given up on already, and only crew has not heard
		if (reading.isGivenUp) {
			await this.importPast(job, reading, true);

			return;
		}

		const outcome = await this.sortNextPart(job, reading);

		if (outcome === 'waiting') {
			return;
		}

		if (outcome === 'failed') {
			reading.failures++;
			reading.until = this.now() + PAST_WAIT_MS;
		}

		if (outcome === 'refused') {
			this.countRefusal(reading);
		}

		reading.isGivenUp ||= outcome === 'unreadable' || reading.failures >= PAST_TRIES;

		if (reading.isGivenUp || (outcome === 'sorted' && reading.parts?.length === 0)) {
			await this.importPast(job, reading, reading.isGivenUp);
		}
	}

	// It is this one's fault once Claude answered something else in between
	private countRefusal(reading: Reading): void {
		if (reading.refused === 0) {
			reading.answersThen = this.answers;
		}

		reading.until = this.now() + growingWait(reading.refused);
		reading.refused++;
		reading.isGivenUp =
			reading.refused >= PAST_REFUSED_TRIES ||
			(reading.refused >= PAST_TRIES && this.answers > reading.answersThen);
	}

	private async sortNextPart(job: PastJob, reading: Reading): Promise<PartOutcome> {
		const { ref } = job;

		try {
			reading.parts ??= partExchanges(await readConversation(job));
		} catch (error) {
			log.warn('earlier conversation cannot be read', { ref, error: String(error) });

			return 'unreadable';
		}

		const [part] = reading.parts;

		if (!part) {
			return 'sorted';
		}

		const asked = await askSonnet(this.options, {
			systemPrompt: PIECES_PROMPT,
			prompt: buildPiecesRequest(part, reading.pieces),
			about: { ref, messages: part.length },
			signal: this.abort.signal,
		});

		if (this.abort.signal.aborted) {
			return 'waiting';
		}

		if (asked.kind === 'refused') {
			const isPaused = await this.pauseIfNeeded(pastKeyOf(job), asked.reason);

			// What stops all writing says nothing of this conversation
			return isPaused ? 'waiting' : 'refused';
		}

		await this.noteAnswer();

		const sorted = sortPart(part, reading.pieces, asked.text);

		if (!sorted) {
			log.warn('pieces unreadable', { ref, chars: asked.text.length });

			return 'failed';
		}

		reading.pieces = sorted;
		reading.parts.shift();
		reading.failures = 0;
		reading.refused = 0;

		return 'sorted';
	}

	private async importPast(job: PastJob, reading: Reading, failed: boolean): Promise<void> {
		const { ref, conversation } = job;
		const pieces = failed ? [] : reading.pieces;
		const { code, stderr } = await this.options.run(['changelog', '_import', ref], {
			stdin: JSON.stringify({ conversation, failed, pieces }),
			timeoutMs: CREW_TIMEOUT_MS,
		});

		if (code === 0) {
			this.readings.delete(pastKeyOf(job));
			log.info('earlier conversation read', { ref, failed, pieces: pieces.length });

			return;
		}

		log.info('earlier conversation not taken', { ref, code, reason: stderr.split('\n')[0] });

		if (code === STALE_CODE || code === GONE_CODE) {
			// Stopped meanwhile. Asked for again at once, it is read anew, and never over and over
			this.readings.set(pastKeyOf(job), {
				...createReading(),
				until: this.now() + LOOK_EVERY_MS,
			});

			return;
		}

		// Sorted and paid for: only the handing over is tried again
		reading.until = this.now() + growingWait(reading.notTaken);
		reading.notTaken++;
	}

	private async refused(job: WriteUpJob, reason: PauseReason): Promise<void> {
		if (reason === 'error') {
			this.holdBack(job);
		}

		await this.pauseIfNeeded(keyOf(job), reason);
	}

	// A limit or a login stops all writing. Anything else may be that one job's: it waits alone, until
	// a second job in a row says it is not. Whether it stopped
	private async pauseIfNeeded(key: string, reason: PauseReason): Promise<boolean> {
		const isAlone = this.failedLast === null || this.failedLast === key;

		if (reason === 'error') {
			this.failedLast = key;
		}

		const isPaused = reason !== 'error' || !isAlone;

		if (isPaused) {
			await this.pause(reason);
		}

		return isPaused;
	}

	private holdBack(job: WriteUpJob): void {
		const failures = this.entryWaits.get(keyOf(job))?.failures ?? 0;

		this.entryWaits.set(keyOf(job), {
			until: this.now() + growingWait(failures),
			failures: failures + 1,
		});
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
		await this.tellPaused(reason);
	}

	private async noteAnswer(): Promise<void> {
		this.pauses = 0;
		this.failedLast = null;
		this.answers++;
		await this.tellPaused(null);
	}

	/** crew keeps the reason for the page: why no summary is being written, or that they are again. */
	private async tellPaused(reason: PauseReason | 'missing' | null): Promise<void> {
		if (this.pausedFor === reason) {
			return;
		}

		this.pausedFor = reason;
		await this.options.run(['changelog', '_paused', ...(reason ? [reason] : [])], {
			timeoutMs: CREW_TIMEOUT_MS,
		});
	}
}

const keyOf = ({ ref, n }: WriteUpJob): string => `${ref} ${n}`;

// ref: a workstream, or the project of several
const isOf = (ref: string, key: string): boolean =>
	key.startsWith(`${ref} `) || key.startsWith(`${ref}/`);

const pastKeyOf = ({ ref, conversation }: PastJob): string => `${ref} ${conversation}`;
