import { createLogger } from '../../log.js';
import type {
	Args,
	ClientMessage,
	ServerMessage,
	ToolErrorCode,
	ToolRunResult,
} from '../../shared/os-protocol.js';
import { type CancelTimer, type Clock, SYSTEM_CLOCK } from '../clock.js';

const log = createLogger('os');

export const RUN_TOOL_TIMEOUT_MS = 10_000;

export type RunToolOutcome =
	| { ok: true; result: ToolRunResult; ms: number }
	| { ok: false; code: ToolErrorCode; message: string; ms: number };

interface RunToolParams {
	tool: string;
	args: Args;
	resultId: string;
	turnId: string | null;
	/** Absolute deadline (ms since epoch) for the whole turn; the request never outlives it */
	deadline?: number;
}

interface PendingRequest {
	resolve: (outcome: RunToolOutcome) => void;
	cancelTimer: CancelTimer;
	startedAt: number;
	tool: string;
}

interface BrowserLinkOptions {
	timeoutMs?: number;
	clock?: Clock;
}

/** Asks the browser to run tools. Never throws: every failure comes back as a typed outcome. */
export class BrowserLink {
	private readonly timeoutMs: number;
	private readonly clock: Clock;
	private send: ((message: ServerMessage) => void) | null = null;
	private readonly pending = new Map<string, PendingRequest>();
	private seq = 0;

	constructor({ timeoutMs, clock }: BrowserLinkOptions = {}) {
		this.timeoutMs = timeoutMs ?? RUN_TOOL_TIMEOUT_MS;
		this.clock = clock ?? SYSTEM_CLOCK;
	}

	/** The newest socket is the only live link: requests in flight on the old one fail at once. */
	connect(send: (message: ServerMessage) => void): void {
		this.failAll('LINK_CLOSED', 'the browser reconnected');
		this.send = send;
	}

	disconnect(): void {
		this.send = null;
		this.failAll('LINK_CLOSED', 'the browser disconnected');
	}

	run({ tool, args, resultId, turnId, deadline }: RunToolParams): Promise<RunToolOutcome> {
		const startedAt = this.clock.now();
		const send = this.send;

		if (!send) {
			return Promise.resolve({
				ok: false,
				code: 'LINK_CLOSED',
				message: 'no browser connected',
				ms: 0,
			});
		}

		// Out of time already: never send, so a write can't land after the turn gave up on it
		if (deadline !== undefined && deadline <= startedAt) {
			return Promise.resolve({
				ok: false,
				code: 'DEADLINE_PASSED',
				message: 'the turn ran out of time',
				ms: 0,
			});
		}

		const requestId = `q${++this.seq}`;
		const budget = Math.max(
			0,
			Math.min(this.timeoutMs, (deadline ?? Number.POSITIVE_INFINITY) - startedAt),
		);

		return new Promise((resolve) => {
			const cancelTimer = this.clock.after(budget, () => {
				this.pending.delete(requestId);
				log.warn('tool run timed out', { requestId, turnId, tool, budgetMs: budget });
				resolve({
					ok: false,
					code: 'TIMEOUT',
					message: `${tool} took longer than ${budget}ms`,
					ms: this.clock.now() - startedAt,
				});
			});

			this.pending.set(requestId, { resolve, cancelTimer, startedAt, tool });
			send({ type: 'run_tool', requestId, turnId, resultId, tool, args });
		});
	}

	/** False when nothing waits under that id any more: a late reply is dropped, never applied. */
	receive(message: Extract<ClientMessage, { type: 'tool_result' }>): boolean {
		const request = this.take(message.requestId);

		if (!request) {
			log.warn('late tool result dropped', { requestId: message.requestId });

			return false;
		}

		const ms = this.clock.now() - request.startedAt;
		request.resolve(
			message.outcome.ok
				? { ok: true, result: message.outcome.result, ms }
				: {
						ok: false,
						code: message.outcome.error.code,
						message: message.outcome.error.message,
						ms,
					},
		);

		return true;
	}

	/** Fails one request at once, e.g. when its reply arrived but could not be read. False when none waits. */
	fail(
		requestId: string,
		code: ToolErrorCode,
		message = 'the browser sent a result that could not be read',
	): boolean {
		const request = this.take(requestId);

		if (!request) {
			return false;
		}

		log.warn('tool run failed', { requestId, tool: request.tool, code });
		request.resolve({ ok: false, code, message, ms: this.clock.now() - request.startedAt });

		return true;
	}

	private take(requestId: string): PendingRequest | null {
		const request = this.pending.get(requestId);

		if (!request) {
			return null;
		}

		this.pending.delete(requestId);
		request.cancelTimer();

		return request;
	}

	private failAll(code: ToolErrorCode, message: string): void {
		for (const [requestId, request] of this.pending) {
			request.cancelTimer();
			request.resolve({ ok: false, code, message, ms: this.clock.now() - request.startedAt });
			log.warn('tool run failed: link closed', { requestId, tool: request.tool });
		}

		this.pending.clear();
	}
}
