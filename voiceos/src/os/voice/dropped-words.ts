// A dictation dropped by a click takes the words still on their way with it: said for the box, they are
// no request. Pure over the times it is given.
import { isSameRequest } from './early-turn.js';
import { HEARING_STALE_MS } from './relay-quiet.js';

/** Words said just before the click may not even show as heard yet. */
export const DROP_GRACE_MS = 500;

export class DroppedWords {
	/** Words landing before this are the dropped ones; given up on after, or the next ones would go too */
	private until: number | null = null;
	private landed: string | null = null;

	drop(isHearing: boolean, now: number): void {
		this.until = now + (isHearing ? HEARING_STALE_MS : DROP_GRACE_MS);
		this.landed = null;
	}

	isExpected(now: number): boolean {
		return this.until !== null && now < this.until;
	}

	/** Still being said. */
	heard(now: number): void {
		if (this.isExpected(now)) {
			this.until = now + HEARING_STALE_MS;
		}
	}

	land(text: string): void {
		this.until = null;
		this.landed = text;
	}

	/** A call made now is about the words that landed: nothing newer is being heard. */
	isCallFor(hearing: string[]): boolean {
		return (
			this.landed !== null &&
			(hearing.length === 0 || isSameRequest(hearing.join(' '), this.landed))
		);
	}

	clear(): void {
		this.until = null;
		this.landed = null;
	}
}
