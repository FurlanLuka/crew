import { createLogger } from '../../log.js';
import type {
	ActionSpec,
	Args,
	Manifest,
	ServerMessage,
	WorkspaceView,
} from '../../shared/os-protocol.js';
import type { Clock } from '../clock.js';
import { directPaneOf } from '../rules/direct.js';
import { type HistoryEntry, pruneToTools } from '../rules/history.js';
import type { WorkspaceState } from '../rules/state.js';
import {
	observedScreenOf,
	type PaneText,
	paneTextsOf,
	type Screen,
	screenOf,
} from '../rules/view.js';
import { centreOf } from '../rules/workspace-rules.js';
import { openAnnounced, showAnnouncement } from './announcements.js';
import type { BrowserLink } from './browser-link.js';
import { back, close, closeAll, focus, undo } from './builtins.js';
import { click, confirm, report } from './clicks.js';
import type { SessionCommand } from './command.js';
import { type IdPrefix, SessionCore } from './core.js';
import { dictate, dictationOp } from './dictating.js';
import { dictationOpenedBy, isStraySend, startWordOf } from './dictation-state.js';
import { execute } from './execute.js';
import { message } from './message.js';
import { done, type Outcome, SUPERSEDED } from './outcome.js';
import { rerunAll } from './refresh.js';

const log = createLogger('os');

const QUIET_DONE = done('');

/** The offer's label ends with the news in brackets: "(just announced: store-front asks: push it?)" */
const NEWS_ASKS = /\basks: |\?\)$/;

export interface MessagePane {
	paneId: string;
	/** Its action's own args: how the page knows whose box it is */
	args: Args;
}

interface PerformOptions {
	/** Checked when the command's turn in the queue comes: true means a newer turn took over, so it never runs */
	supersededIf?: () => boolean;
}

interface SessionOptions {
	id: string;
	link?: BrowserLink;
	clock?: Clock;
}

/**
 * One tab's workspace, owned by the server. It changes only through `perform`, which runs every command
 * after the ones before it, so two turns or clicks never interleave.
 */
export class WorkspaceSession {
	readonly id: string;
	private readonly core: SessionCore;
	/** The connected browser has said hello since it connected: its manifest is the one in use */
	private isGreeted = false;
	private queue: Promise<unknown> = Promise.resolve();

	constructor({ id, link, clock }: SessionOptions) {
		this.id = id;
		this.core = new SessionCore({
			...(link ? { link } : {}),
			...(clock ? { clock } : {}),
			onOfferExpired: (action) =>
				void this.enqueue(async () => {
					if (this.core.announced.expire(action)) {
						this.core.push(null);
					}
				}),
		});
	}

	get link(): BrowserLink {
		return this.core.link;
	}

	get state(): WorkspaceState {
		return this.core.workspace;
	}

	get history(): readonly HistoryEntry[] {
		return this.core.past;
	}

	/** How many steps the workspace has taken: a new one means the screen changed */
	get steps(): number {
		return this.core.steps;
	}

	/** True with any history: an irreversible step still answers undo, with its reason. */
	get hasHistory(): boolean {
		return this.core.past.length > 0;
	}

	/** A browser is connected and has said hello: news shown now can carry a target its tools know. */
	get isReady(): boolean {
		return this.core.send !== null && this.isGreeted;
	}

	/** True while speech is being taken into a field: it is text, not a request */
	get isDictating(): boolean {
		return this.core.dictation !== null;
	}

	/** Voice is on and takes nothing said but "listen" */
	get isPaused(): boolean {
		return this.core.isPaused;
	}

	/** At once, not in the queue: the very next words are already for nobody. */
	setPaused(isPaused: boolean): void {
		if (this.core.isPaused !== isPaused) {
			this.core.isPaused = isPaused;
			this.core.push(null);
		}
	}

	/** The start word of the first dictated field on screen, to say how to write something down */
	get dictationStartWord(): string | null {
		return startWordOf(this.core);
	}

	opensDictation(heard: string): boolean {
		return dictationOpenedBy(this.core, heard) !== null;
	}

	isStraySend(heard: string): boolean {
		return isStraySend(this.core, heard);
	}

	newId(prefix: IdPrefix): string {
		return this.core.newId(prefix);
	}

	kindOf(tool: string): ReturnType<SessionCore['kindOf']> {
		return this.core.kindOf(tool);
	}

	/** After every state push (the voice relay republishes the screen to Omnio). Returns the unsubscribe. */
	onState(listener: () => void): () => void {
		this.core.stateListeners.add(listener);

		return () => this.core.stateListeners.delete(listener);
	}

	/** The only way to change the workspace: runs after everything queued before it, never alongside. */
	perform(command: SessionCommand, { supersededIf }: PerformOptions = {}): Promise<Outcome> {
		return this.enqueue(async () => (supersededIf?.() ? SUPERSEDED : this.run(command)));
	}

	/** Everything asked for so far has run. */
	settled(): Promise<void> {
		return this.enqueue(async () => undefined);
	}

	connect(send: (message: ServerMessage) => void): void {
		this.core.send = send;
		this.isGreeted = false;
		this.link.connect(send);
	}

	disconnect(): void {
		this.core.send = null;
		this.link.disconnect();
	}

	/** Gone for good: pending tool runs fail now and the announced offer's timer stops. */
	dispose(): void {
		this.disconnect();
		this.core.announced.dispose();
		this.core.stateListeners.clear();
	}

	emit(message: ServerMessage): void {
		this.core.emit(message);
	}

	toast(text: string): void {
		this.core.toast(text);
	}

	view(): WorkspaceView {
		return this.core.view();
	}

	/** The pane on screen that takes what is said that is no other request; null when none does. */
	get messagePane(): MessagePane | null {
		const found = directPaneOf(this.core.workspace);

		return found && { paneId: found.pane.id, args: found.action.args };
	}

	/** Words said to that pane that did not go: the page keeps them in its box. */
	keepWords(args: Args, text: string): void {
		this.core.keepWords(args, text);
	}

	/** The latest news, whatever it is about, asked something and is still fresh: a yes may be for it. */
	get isNewsAsking(): boolean {
		return this.askingNews !== null;
	}

	get askingNews(): ActionSpec | null {
		const { action } = this.core.announced;

		return action !== null && NEWS_ASKS.test(action.label) ? action : null;
	}

	/** The latest news' "open it" while it is fresh, asked something, and is not about what is on screen. */
	get askedElsewhere(): ActionSpec | null {
		const { action } = this.core.announced;

		if (!action || !NEWS_ASKS.test(action.label)) {
			return null;
		}

		return this.isShowing(action) ? null : action;
	}

	/** Whether the card this opens is in play already. */
	isShowing({ tool, args }: Pick<ActionSpec, 'tool' | 'args'>): boolean {
		return centreOf(this.core.workspace).some(
			(pane) => pane.tool === tool && JSON.stringify(pane.args) === JSON.stringify(args),
		);
	}

	/** The compact screen Jev and Haiku read to resolve "this", "her", "the second one". */
	screen(): Screen {
		return screenOf(this.core.workspace);
	}

	/** The screen as Omnio reads it, with what lately went on in each pane. */
	observedScreen(): Screen {
		return observedScreenOf(this.core.workspace);
	}

	/** What the panes in the centre hold as plain text: only for answering about them. */
	paneTexts(): PaneText[] {
		return paneTextsOf(this.core.workspace);
	}

	/** The manifest's roots, with the latest announcement's "open it" first while it is fresh. */
	roots(): ActionSpec[] {
		return this.core.roots();
	}

	/** The roots a request in words may mean. */
	spokenRoots(): ActionSpec[] {
		return this.core.spokenRoots();
	}

	/**
	 * An early guess was replaced by the full request: when the guess took exactly one step and the full
	 * request exactly one more, the two become one, so one undo goes back to the screen before the guess.
	 */
	foldEarlyStep({ before, after }: { before: number; after: number }): void {
		const { core } = this;
		const [guess, full] = core.past.slice(-2);

		if (after !== before + 1 || core.steps !== after + 1 || !guess || !full) {
			return;
		}

		core.past = [...core.past.slice(0, -2), { ...full, state: guess.state }];
		log.info("early guess folded into the full request's undo step");
	}

	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);

		this.queue = run.catch(() => undefined);

		return run;
	}

	private async run(command: SessionCommand): Promise<Outcome> {
		const { core } = this;

		switch (command.type) {
			case 'hello':
				await this.hello(command.manifest);

				return QUIET_DONE;
			case 'click':
				return click(core, command);
			case 'confirm':
				return confirm(core, command);
			case 'execute':
				return execute(core, command);
			case 'message':
				return message(core, command);
			case 'dictate':
				return dictate(core, command);
			case 'dictation':
				return dictationOp(core, command);
			case 'focus':
				return focus(core, command.groupId, command.turnId);
			case 'close':
				return close(core, command.paneId, command.turnId);
			case 'back':
				return back(core, command.turnId);
			case 'close_all':
				return closeAll(core, command.turnId);
			case 'undo':
				return undo(core, command.turnId, command.historyDepth);
			case 'open_announced':
				return openAnnounced(core, command.announcementId, command.turnId);
			case 'report':
				report(core, command.panes);

				return QUIET_DONE;
			case 'show_announcement': {
				const announcement = command.take();

				if (announcement) {
					showAnnouncement(core, announcement);
					command.shown?.(announcement);
				}

				return QUIET_DONE;
			}
		}
	}

	/** Drops what the browser no longer has, then reloads every pane. */
	private async hello(manifest: Manifest): Promise<void> {
		const { core } = this;
		const names = new Set(manifest.tools.map((t) => t.name));
		const gone = core.tools.tools.filter((t) => !names.has(t.name)).map((t) => t.name);

		core.tools = manifest;
		this.isGreeted = true;

		if (gone.length) {
			log.info('manifest changed: tools removed', { gone });
			const pruned = pruneToTools({ state: core.workspace, history: core.past, names });

			core.workspace = pruned.state;
			core.past = pruned.history;
		}

		core.emit({ type: 'welcome', sessionId: this.id });
		core.flushUnsent();
		core.push(null);
		await rerunAll(core, null);
	}
}
