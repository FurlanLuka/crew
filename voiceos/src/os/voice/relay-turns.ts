import { evictOldest } from '../bounded.js';
import type { TurnOutcome } from '../observer.js';
import { SUPERSEDED } from '../session/outcome.js';

const MAX_FINISHED = 50;

const supersededTurn = (turnId: string): TurnOutcome => ({
	...SUPERSEDED,
	turnId,
	call: '',
	readsPanes: false,
});

/** The voice turns a tool call may ask about: running, finished, or waiting for an early turn to end. */
export class RelayTurns {
	private readonly running = new Map<string, Promise<TurnOutcome>>();
	private readonly finished = new Map<string, TurnOutcome>();
	private readonly claims = new Map<string, (outcome: TurnOutcome) => void>();

	get isRunning(): boolean {
		return this.running.size > 0;
	}

	track(turnId: string, turn: Promise<TurnOutcome>): void {
		this.running.set(turnId, turn);
	}

	/** Final words that wait for an early turn: `settle` ends the wait. */
	claim(turnId: string): void {
		const { promise, resolve } = Promise.withResolvers<TurnOutcome>();

		this.claims.set(turnId, resolve);
		this.running.set(turnId, promise);
	}

	/** Final: kept for tool calls, and handed to final words that waited for it. */
	settle(turnId: string, outcome: TurnOutcome): void {
		this.claims.get(turnId)?.(outcome);
		this.claims.delete(turnId);
		this.finished.set(turnId, outcome);
		evictOldest(this.finished, MAX_FINISHED);
		// A failed turn must not leave the line looking busy for good
		this.running.delete(turnId);
	}

	/** It ended with nothing a tool call could ask about. */
	forget(turnId: string): void {
		this.running.delete(turnId);
	}

	/** The early turn it waits for will not settle it: superseded, and the line stops looking busy. */
	dropClaim(turnId: string): void {
		this.claims.get(turnId)?.(supersededTurn(turnId));
		this.claims.delete(turnId);
		this.running.delete(turnId);
	}

	dropClaims(): void {
		for (const turnId of [...this.claims.keys()]) {
			this.dropClaim(turnId);
		}
	}

	finishedAs(turnId: string): TurnOutcome | null {
		return this.finished.get(turnId) ?? null;
	}

	outcomeOf(turnId: string): Promise<TurnOutcome> {
		return (
			this.running.get(turnId) ??
			Promise.resolve(this.finished.get(turnId) ?? supersededTurn(turnId))
		);
	}
}
