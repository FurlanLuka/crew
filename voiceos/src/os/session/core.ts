import type {
	ActionSpec,
	Args,
	Manifest,
	ServerMessage,
	ToolKind,
	WorkspaceView,
} from '../../shared/os-protocol.js';
import { type Clock, SYSTEM_CLOCK } from '../clock.js';
import { centreOf } from '../rules/workspace-rules.js';
import { type HistoryEntry, pushHistory, retainedResultIds } from '../rules/history.js';
import { EMPTY_WORKSPACE, type Pending, type WorkspaceState } from '../rules/state.js';
import { toWorkspaceView } from '../rules/view.js';
import { AnnouncedOffer } from './announced-offer.js';
import { BrowserLink } from './browser-link.js';
import type { Dictation } from './dictation.js';
import { captureOf, dropStaleDictation, restoreHeldSend } from './dictation-state.js';
import { PaneLoader, TurnDeadlines } from './pane-loader.js';

/** One counter for every kind of id, so the order things are made in is visible in the ids. */
export type IdPrefix = 'p' | 'g' | 'r' | 't' | 'n' | 'c';

type UnsentMessage = Extract<ServerMessage, { type: 'unsent' }>;

interface SessionCoreOptions {
	link?: BrowserLink;
	clock?: Clock;
	/** The announced offer ran out: the session takes it off the screen in its own queue */
	onOfferExpired: (action: ActionSpec) => void;
}

/**
 * What a session holds, and the few ways it changes hands: ids, recording a step, telling the browser. The
 * operations on it are functions beside this file, one file per concern; only `WorkspaceSession` runs them,
 * one at a time.
 */
export class SessionCore {
	readonly link: BrowserLink;
	readonly loader: PaneLoader;
	/** The latest announcement's target, offered as a root action until it expires or is used */
	readonly announced: AnnouncedOffer;
	readonly clock: Clock;
	workspace: WorkspaceState = EMPTY_WORKSPACE;
	past: HistoryEntry[] = [];
	/** Counts every recorded step, so a toast's Undo only applies while its step is the latest */
	steps = 0;
	tools: Manifest = { tools: [], roots: [] };
	/** Speech goes into this field instead of being a request, until it is sent, cancelled or its pane goes */
	dictation: Dictation | null = null;
	/** A dictation whose send waits for a yes: a no, or the confirmation dropped, brings it back */
	heldSend: { pendingId: string; dictation: Dictation } | null = null;
	send: ((message: ServerMessage) => void) | null = null;
	readonly stateListeners = new Set<() => void>();
	/** Words that did not go, said while no browser was there to keep them: handed over once one is */
	private unsent: UnsentMessage[] = [];
	private counter = 0;

	constructor({ link, clock, onOfferExpired }: SessionCoreOptions) {
		this.clock = clock ?? SYSTEM_CLOCK;
		this.link = link ?? new BrowserLink({ clock: this.clock });
		this.announced = new AnnouncedOffer({ clock: this.clock, onExpire: onOfferExpired });
		this.loader = new PaneLoader({
			link: this.link,
			deadlines: new TurnDeadlines({ now: this.clock.now }),
			newResultId: () => this.newId('r'),
			kindOf: this.kindOf,
		});
	}

	newId(prefix: IdPrefix): string {
		return `${prefix}${++this.counter}`;
	}

	kindOf = (tool: string): ToolKind | null =>
		this.tools.tools.find((t) => t.name === tool)?.kind ?? null;

	slotOf = (tool: string): string => this.tools.tools.find((t) => t.name === tool)?.slot ?? tool;

	/** The latest announcement's "open it" first, while it is fresh. */
	private withAnnounced(roots: ActionSpec[]): ActionSpec[] {
		const announced = this.announced.action;

		return announced ? [announced, ...roots] : roots;
	}

	roots(): ActionSpec[] {
		return this.withAnnounced(this.tools.roots);
	}

	/** What words may ask for from anywhere: nothing of the manifest's while the big card stands alone. */
	spokenRoots(): ActionSpec[] {
		const [main] = centreOf(this.workspace);

		return this.withAnnounced(main?.result.isAlone ? [] : this.tools.roots);
	}

	/** Voice is on and takes nothing said but "listen" */
	isPaused = false;

	view(): WorkspaceView {
		return toWorkspaceView({
			state: this.workspace,
			roots: this.roots(),
			// An irreversible step still answers undo, with its reason
			canUndo: this.past.length > 0,
			historyDepth: this.steps,
			capture: captureOf(this),
			isPaused: this.isPaused,
		});
	}

	emit(message: ServerMessage): void {
		this.send?.(message);
	}

	/** Hands words that did not go to the page, which keeps them in the box of the pane they were for. */
	keepWords(args: Args, text: string): void {
		this.unsent.push({ type: 'unsent', args, text });
		this.flushUnsent();
	}

	flushUnsent(): void {
		if (!this.send) {
			return;
		}

		for (const message of this.unsent.splice(0)) {
			this.emit(message);
		}
	}

	toast(text: string, isUndoable = false): void {
		this.emit({
			type: 'toast',
			id: this.newId('n'),
			text,
			undoable: isUndoable,
			historyDepth: this.steps,
		});
	}

	push(turnId: string | null): void {
		restoreHeldSend(this);
		dropStaleDictation(this);
		this.emit({
			type: 'state',
			view: this.view(),
			retain: retainedResultIds(this.workspace, this.past),
			turnId,
		});

		for (const listener of this.stateListeners) {
			listener();
		}
	}

	record(entry: HistoryEntry): void {
		this.past = pushHistory(this.past, entry);
		this.steps += 1;
	}

	/** Takes the waiting confirmation off the screen and hands it back, for whoever has to say so. */
	dropPending(): Pending | null {
		const dropped = this.workspace.pending;

		if (dropped) {
			this.workspace = { ...this.workspace, pending: null };
		}

		return dropped;
	}
}
