/**
 * While the person dictates, nothing is said back: whatever Omnio answers to dictated words is neither played
 * nor captioned. It lifts with the first result that is not a piece of the dictation.
 */
export class SpeechGate {
	private isShut = false;
	/** The message already playing when it shut: its end still goes through, or the line looks busy for good */
	private playing: number | null = null;

	get isMuted(): boolean {
		return this.isShut;
	}

	set(isMuted: boolean, speakingIndex: number | null): void {
		if (!isMuted) {
			this.playing = null;
		} else if (!this.isShut) {
			this.playing = speakingIndex;
		}

		this.isShut = isMuted;
	}

	/** Whether a message's end or cancel reaches the browser. */
	letsEndThrough(messageIndex: number): boolean {
		if (!this.isShut) {
			return true;
		}

		if (this.playing !== messageIndex) {
			return false;
		}

		this.playing = null;

		return true;
	}
}
