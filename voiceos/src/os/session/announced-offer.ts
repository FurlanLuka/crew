import type { ActionSpec, Announcement, ToolKind } from '../../shared/os-protocol.js';
import type { CancelTimer, Clock } from '../clock.js';

/** "Open it" after an announcement only means that announcement for this long. */
export const ANNOUNCED_OPEN_MS = 60_000;
/** The chip and the toast button that open an announcement's target */
export const ANNOUNCED_OPEN_LABEL = 'Open it, show me that';
/** Said alone, these mean the latest news and nothing else; "open it" may answer the session on screen */
const GO_THERE = [
	'go there',
	"let's go there",
	'take me there',
	'bring me there',
	'open directly',
	'open it directly',
	'open that directly',
	'go to that session',
	'open that session',
	'switch to that session',
];

export interface Announced {
	/** The producer's id: the toast's Open button names it, so it never opens a newer one's target */
	announcementId: string;
	action: ActionSpec;
	until: number;
}

interface AnnouncedActionParams {
	announcement: Announcement;
	/** What the target names in this manifest; only a view can be opened */
	targetKind: ToolKind | null;
	actionId: string;
	now: number;
}

/** The short-lived root action that opens an announcement's target, or null when it has none it can open. */
export const announcedActionOf = ({
	announcement,
	targetKind,
	actionId,
	now,
}: AnnouncedActionParams): Announced | null => {
	const open = announcement.open;

	if (!open || targetKind !== 'view') {
		return null;
	}

	// Parentheses in the news would stop the chip text from ending at the label
	const subject = announcement.text.replace(/[()]/g, '');

	return {
		announcementId: announcement.id,
		action: {
			id: actionId,
			label: `${ANNOUNCED_OPEN_LABEL} (just announced: ${subject})`,
			tool: open.tool,
			placement: 'new',
			args: open.args,
			params: {},
			exact: { words: GO_THERE },
		},
		until: now + ANNOUNCED_OPEN_MS,
	};
};

interface AnnouncedOfferOptions {
	clock: Clock;
	/** The offer ran out: the owner takes it off the screen (with `expire`) inside its own queue */
	onExpire: (action: ActionSpec) => void;
}

/** The latest announcement's target, offered as a root action until it expires or is used. */
export class AnnouncedOffer {
	private readonly clock: Clock;
	private readonly onExpire: (action: ActionSpec) => void;
	private current: Announced | null = null;
	private cancelTimer: CancelTimer | null = null;

	constructor({ clock, onExpire }: AnnouncedOfferOptions) {
		this.clock = clock;
		this.onExpire = onExpire;
	}

	/** Something is on offer, fresh or not yet taken off the screen. */
	get isOffered(): boolean {
		return this.current !== null;
	}

	/** The root action while it is fresh. */
	get action(): ActionSpec | null {
		return this.current && this.clock.now() < this.current.until ? this.current.action : null;
	}

	/** Replaces whatever was on offer; null clears it. */
	offer(next: Announced | null): void {
		this.clearTimer();
		this.current = next;

		if (!next) {
			return;
		}

		// The chip goes away on its own: nobody has to say anything for the screen to catch up
		this.cancelTimer = this.clock.after(next.until - this.clock.now(), () => {
			this.cancelTimer = null;
			this.onExpire(next.action);
		});
	}

	/** The offer for that announcement while it is the latest and still fresh. */
	find(announcementId: string): Announced | null {
		const current = this.current;

		return current && current.announcementId === announcementId && this.clock.now() < current.until
			? current
			: null;
	}

	/** Used once: a second "open it" means something else. */
	take(actionId: string): void {
		if (this.current?.action.id === actionId) {
			this.offer(null);
		}
	}

	/** True when that action was still on offer and is now gone. */
	expire(action: ActionSpec): boolean {
		if (this.current?.action !== action) {
			return false;
		}

		this.offer(null);

		return true;
	}

	dispose(): void {
		this.offer(null);
	}

	private clearTimer(): void {
		this.cancelTimer?.();
		this.cancelTimer = null;
	}
}
