export const TAIL_MS = 250;

export interface PushResult {
	send: Int16Array[];
	shouldStop: boolean;
}

export interface PressResult {
	shouldStopFirst: boolean;
}

type PttPhase = 'idle' | 'talking' | 'tail';

// A dictation's audio: nothing before the press, everything while it lasts, and a short tail after
// the release so the last word is not cut off.
export class PttBuffer {
	private phase: PttPhase = 'idle';
	private tailSamplesLeft = 0;

	constructor(
		private sampleRate: number,
		private tailMs = TAIL_MS,
	) {}

	get isTalking(): boolean {
		return this.phase === 'talking' || this.phase === 'tail';
	}

	press(): PressResult {
		// A press in the previous tail ends it now: two dictations never share a stream.
		const shouldStopFirst = this.phase === 'tail';
		this.phase = 'talking';

		return { shouldStopFirst };
	}

	release(): void {
		if (this.phase !== 'talking') {
			return;
		}

		this.phase = 'tail';
		this.tailSamplesLeft = Math.round((this.sampleRate * this.tailMs) / 1000);
	}

	push(chunk: Int16Array): PushResult {
		switch (this.phase) {
			case 'idle':
				return { send: [], shouldStop: false };
			case 'talking':
				return { send: [chunk], shouldStop: false };

			case 'tail': {
				this.tailSamplesLeft -= chunk.length;

				if (this.tailSamplesLeft > 0) {
					return { send: [chunk], shouldStop: false };
				}

				this.phase = 'idle';

				return { send: [chunk], shouldStop: true };
			}
		}
	}
}
