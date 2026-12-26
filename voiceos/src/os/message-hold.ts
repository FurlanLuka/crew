// Words said to a pane wait here until the person stops talking, and go as one message. Omnio ends a stretch of
// speech whenever it calls the tool, every few seconds of someone still talking, so its cuts end no message.
import { createLogger } from '../log.js';
import { MAX_DICTATION_CHARS } from '../shared/os-protocol.js';
import type { CancelTimer, Clock } from './clock.js';
import type { DirectTarget } from './rules/direct.js';

const log = createLogger('os');

/** How long nobody must be heard before what was said goes: longer than a breath or a moment's thought. */
export const MESSAGE_HOLD_MS = 2_000;
/** New words this soon after the last ones are the same speech, cut in two: they are no request of their own. */
export const CONTINUES_MS = 1_000;
/** A turn still deciding may add its words: looked at again this soon. */
const RECHECK_MS = 250;

export interface HeldMessage {
	target: DirectTarget;
	text: string;
	turnId: string;
}

interface MessageHoldOptions {
	clock: Clock;
	holdMs: number;
	/** A turn runs whose words may belong to what is held */
	isDeciding: () => boolean;
	/** `keepsScreen`: something is about to act on the screen as it is shown now */
	send: (message: HeldMessage, how: { keepsScreen: boolean }) => Promise<void>;
}

export class MessageHold {
	private held: HeldMessage | null = null;
	private spokenAt = 0;
	private cancel: CancelTimer | null = null;
	/** Sends still under way: what comes after a message waits for it */
	private sending: Promise<void> = Promise.resolve();

	constructor(private readonly options: MessageHoldOptions) {}

	get text(): string {
		return this.held?.text ?? '';
	}

	get target(): DirectTarget | null {
		return this.held?.target ?? null;
	}

	/** The person was heard saying something new. */
	heard(): void {
		this.spokenAt = this.options.clock.now();

		if (this.held) {
			this.arm(this.options.holdMs);
		}
	}

	/** Added to what is held for the same pane; anything else held goes first. */
	async add(message: HeldMessage): Promise<void> {
		const joined = this.held ? `${this.held.text} ${message.text.trim()}` : message.text.trim();
		const isSamePane = this.held?.target.paneId === message.target.paneId;

		if (this.held && (!isSamePane || joined.length > MAX_DICTATION_CHARS)) {
			await this.release();
			this.held = { ...message, text: message.text.trim() };
		} else {
			this.held = { ...message, text: joined };
		}

		log.info('message held', { turnId: message.turnId, length: this.held.text.length });
		const quietFor = this.options.clock.now() - this.spokenAt;

		this.arm(Math.max(this.options.holdMs - quietFor, 0));
	}

	/** Sends what is held now. Resolves once it, and any before it, has gone. */
	release({ keepsScreen = false } = {}): Promise<void> {
		const { held } = this;

		this.cancel?.();
		this.cancel = null;
		this.held = null;

		if (held) {
			// Started at once: what the caller does next is queued behind it
			const sent = this.options.send(held, { keepsScreen });

			this.sending = Promise.all([this.sending, sent]).then(() => undefined);
		}

		return this.sending;
	}

	private arm(ms: number): void {
		this.cancel?.();
		this.cancel = this.options.clock.after(ms, () => {
			if (this.options.isDeciding()) {
				this.arm(RECHECK_MS);

				return;
			}

			void this.release();
		});
	}
}
