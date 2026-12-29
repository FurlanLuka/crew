import {
	type AnnouncePriority,
	type Args,
	MAX_DICTATION_CHARS,
	type ServerMessage,
	serverMessageSchema,
	type Suggestion,
	type ViewPane,
	type WorkspaceView,
} from '../../../shared/os-protocol.js';
import { safeJson } from '../../../shared/safe-json.js';
import {
	announceToastId,
	IDLE_TURN,
	type Toast,
	type TurnCaption,
	toastsOnState,
	turnCaptionOf,
	withAnnouncement,
	withoutToast,
	withToast,
} from './client-folds.js';
import { PaneReports } from './pane-reports.js';
import {
	type ConnectionChange,
	type ConnectionStatus,
	SessionConnection,
} from './session-connection.js';
import type { ToolRuntime } from './tool-runtime.js';
import { VoiceLine, type VoiceStatus } from './voice/voice-line.js';

export type { Toast, TurnCaption } from './client-folds.js';

export interface VoiceSnapshot {
	status: VoiceStatus;
	message: string;
	/** What an error is about, when the person can do something about it: this browser's mic, or a key */
	cause?: 'mic' | 'key';
}

export interface ClientSnapshot {
	connection: ConnectionStatus;
	/** The server's sentence for the person while `refused` or `ended` */
	notice: string | null;
	view: WorkspaceView | null;
	turn: TurnCaption;
	toasts: Toast[];
	voice: VoiceSnapshot;
	/** Bumps whenever cached pane data changes, so components re-read it */
	dataVersion: number;
}

const VOICE_OFF: VoiceSnapshot = { status: 'off', message: '' };
const SPEAKING_MS = 2400;
const TOAST_MS = 5000;
/** How long reports gather before one message carries them: at most five a second, always ending on the latest */
const REPORT_FLUSH_MS = 200;
/** One toast for every refused request, so a burst shows one line, not a stack */
const RATE_LIMITED_TOAST = 'rate-limited';
/** Long enough to read, and to say "open it" while it is still there; urgent ones stay longer */
const ANNOUNCE_MS: Record<AnnouncePriority, number> = { urgent: 12_000, normal: 8000, low: 6000 };

export type Unsent = Pick<Extract<ServerMessage, { type: 'unsent' }>, 'args' | 'text'>;

export interface SessionClientOptions<Api> {
	runtime: ToolRuntime<Api>;
	/** Where crew's server is; the page's own origin unless a spec says otherwise */
	origin?: string;
	/** Words said to a pane that its action did not take, with that action's own args: the page keeps them */
	onUnsent?: (unsent: Unsent) => void;
	/** Whether the person is looking at this page now */
	isLookedAt?: () => boolean;
	/** How backoff waits; tests pass one that resolves at once */
	wait?: (ms: number) => Promise<void>;
}

const isPageVisible = (): boolean => document.visibilityState === 'visible';

const realWait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The browser side of a session: renders what the server says, runs tools it asks for, sends intents. */
export class SessionClient<Api> {
	private readonly runtime: ToolRuntime<Api>;
	private readonly wait: (ms: number) => Promise<void>;
	private readonly listeners = new Set<() => void>();
	private readonly voice: VoiceLine;
	private readonly line: SessionConnection;
	private readonly reports = new PaneReports();
	/** One flush is waiting to go: reports until then ride along with it */
	private reportsScheduled = false;
	private snapshot: ClientSnapshot = {
		connection: 'connecting',
		notice: null,
		view: null,
		turn: IDLE_TURN,
		toasts: [],
		voice: VOICE_OFF,
		dataVersion: 0,
	};
	private turnTimer: ReturnType<typeof setTimeout> | null = null;
	/** The person's last word on voice, kept while the socket is down: the server may still hold a line open */
	private isVoiceWanted = false;
	private isVoiceForDictation = false;
	/** How many "off"s the server still owes for ones asked here: any other means voice ended by itself */
	private offsAwaited = 0;
	private readonly isLookedAt: () => boolean;
	private readonly onUnsent: (unsent: Unsent) => void;

	constructor({
		runtime,
		origin,
		onUnsent = () => undefined,
		isLookedAt = isPageVisible,
		wait = realWait,
	}: SessionClientOptions<Api>) {
		this.runtime = runtime;
		this.isLookedAt = isLookedAt;
		this.onUnsent = onUnsent;
		this.wait = wait;
		this.voice = new VoiceLine({
			sendAudio: (pcm) => this.line.sendAudio(pcm),
			sendPosition: (r) =>
				void this.line.send({
					type: 'position',
					message_index: r.messageIndex,
					played_s: r.playedSeconds,
					done: r.done,
				}),
			onMicProblem: (problem) => {
				this.endVoice({
					status: 'error',
					message:
						problem === 'refused'
							? 'Microphone access was refused.'
							: 'The microphone did not open.',
					cause: 'mic',
				});
			},
		});
		this.line = new SessionConnection({
			origin: origin ?? location.origin,
			manifest: () => runtime.manifest(),
			wait,
			onFrame: (raw) => void this.onMessage(raw),
			onChange: (change) => this.onConnection(change),
			onDown: () => {
				this.voice.stop();
				this.offsAwaited = 0;
			},
		});
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);

		return () => this.listeners.delete(listener);
	};

	getSnapshot = (): ClientSnapshot => this.snapshot;

	private update(patch: Partial<ClientSnapshot>): void {
		this.snapshot = { ...this.snapshot, ...patch };
		this.listeners.forEach((l) => {
			l();
		});
	}

	start(): Promise<void> {
		return this.line.start();
	}

	/** Disconnects until `start`: voice goes off, nothing reconnects, the session waits on the server. */
	stop(): void {
		this.reports.clear();
		this.isVoiceWanted = false;
		this.line.stop();
		this.update({ turn: IDLE_TURN });
	}

	/** A fresh session, when the old one ended or was refused. */
	reset(): Promise<void> {
		this.reports.clear();

		return this.line.reset();
	}

	/** Takes the session back from another tab. */
	takeOver(): void {
		this.line.takeOver();
	}

	private onConnection({ status, notice, isGone }: ConnectionChange): void {
		const isComing = status === 'connecting' || status === 'reconnecting' || status === 'open';

		this.update({
			connection: status,
			notice: notice ?? null,
			voice: this.isVoiceWanted && isComing ? { status: 'connecting', message: '' } : VOICE_OFF,
			...(isGone ? { view: null, turn: IDLE_TURN, toasts: [] } : {}),
		});

		if (status !== 'open') {
			return;
		}

		// News goes to the tab looked at last: one that reconnects in the background is not looked at
		if (this.isLookedAt()) {
			this.seen();
			this.sayOnScreen(true);
		}

		// Voice stops with the socket: asked for again, the server picks its line up or opens a new one
		if (this.isVoiceWanted) {
			this.askForVoice();
		}
	}

	/** Off as far as this page goes: the mic at once, the server's line as soon as it can be told. */
	private endVoice(shown: VoiceSnapshot): boolean {
		this.isVoiceWanted = false;
		this.voice.stop();
		this.update({ voice: shown });
		const isSent = this.line.send({ type: 'voice', on: false });

		if (isSent) {
			this.offsAwaited += 1;
		}

		return isSent;
	}

	private async onVoiceStatus({
		status,
		message,
		isKeyProblem,
	}: Extract<ServerMessage, { type: 'voice_status' }>): Promise<void> {
		// The answer to an off asked here: what the page shows since then stays
		if (status === 'off' && this.offsAwaited > 0) {
			this.offsAwaited -= 1;

			return;
		}

		const isLive = status === 'on' || status === 'connecting';

		// Turned off here since, or left on by the page before this one: nobody is listening, and it bills
		if (isLive && !this.isVoiceWanted) {
			if (!this.offsAwaited) {
				this.endVoice(this.snapshot.voice);
			}

			return;
		}

		if (!isLive) {
			this.isVoiceWanted = false;
		}

		this.update({ voice: { status, message, ...(isKeyProblem ? { cause: 'key' as const } : {}) } });
		await this.voice.onStatus(status);
	}

	private async onMessage(raw: string): Promise<void> {
		const parsed = serverMessageSchema.safeParse(safeJson(raw));

		if (!parsed.success) {
			console.warn('[voice-os] a frame this page cannot read', parsed.error.issues.length);

			return;
		}

		const message: ServerMessage = parsed.data;

		switch (message.type) {
			case 'welcome':
				return;
			case 'state':
				this.runtime.retain(message.retain);
				this.reports.retain(message.retain);
				this.update({
					view: message.view,
					dataVersion: this.snapshot.dataVersion + 1,
					toasts: toastsOnState(this.snapshot.toasts, message.view.historyDepth),
				});

				return;
			case 'run_tool': {
				const reply = await this.runtime.run(message);

				if (reply.outcome.ok && reply.outcome.result.kind === 'view') {
					// What the server now holds for it: a report that reads the same is not news
					const { redirect: _never, ...described } = reply.outcome.result.result;
					this.reports.seed(message.resultId, described);
				}

				this.line.send(reply);
				this.update({ dataVersion: this.snapshot.dataVersion + 1 });

				return;
			}
			case 'turn':
				this.showTurn(message);

				return;
			case 'toast':
				this.update({ toasts: withToast(this.snapshot.toasts, message) });
				setTimeout(() => this.dismissToast(message.id), TOAST_MS);

				return;
			case 'announce':
				this.update({ toasts: withAnnouncement(this.snapshot.toasts, message) });
				setTimeout(
					() => this.dismissToast(announceToastId(message.id)),
					ANNOUNCE_MS[message.priority],
				);

				return;
			case 'unsent':
				this.onUnsent(message);

				return;
			case 'voice_status':
				return this.onVoiceStatus(message);
			case 'voice_audio':
				this.voice.play(message.messageIndex, message.audio);

				return;
			case 'voice_end':
				this.voice.end(message.messageIndex);

				return;
			case 'voice_cancel':
				this.voice.cancel(message.messageIndex);

				return;
			case 'error':
				console.warn('[voice-os] the server refused a message', message.code, message.message);

				// A refused request would otherwise vanish: the box already cleared what was typed
				if (message.code === 'RATE_LIMITED') {
					const toast = {
						type: 'toast' as const,
						id: RATE_LIMITED_TOAST,
						text: message.message,
						undoable: false,
						historyDepth: 0,
					};
					this.update({
						toasts: withToast(withoutToast(this.snapshot.toasts, RATE_LIMITED_TOAST), toast),
					});
					setTimeout(() => this.dismissToast(RATE_LIMITED_TOAST), TOAST_MS);
				}

				return;
		}
	}

	private showTurn(turn: Extract<ServerMessage, { type: 'turn' }>): void {
		if (this.turnTimer) {
			clearTimeout(this.turnTimer);
		}

		this.update({ turn: turnCaptionOf(this.snapshot.turn, turn) });

		if (turn.phase === 'speaking') {
			this.turnTimer = setTimeout(
				() => this.update({ turn: { ...this.snapshot.turn, phase: 'idle' } }),
				SPEAKING_MS,
			);
		}
	}

	dismissToast(id: string): void {
		const toasts = withoutToast(this.snapshot.toasts, id);

		if (toasts !== this.snapshot.toasts) {
			this.update({ toasts });
		}
	}

	// --- Intents: each returns false when it could not be sent (disconnected) ---

	runAction(paneId: string, resultId: string, actionId: string, args?: Args): boolean {
		// The server decides on what the panes said last: what they know now goes first
		this.flushReports();

		return this.line.send({
			type: 'run_action',
			paneId,
			resultId,
			actionId,
			...(args ? { args } : {}),
		});
	}

	/** A click outside the cards on what every big card offers: `main` is only the one shown now. */
	runOnAnyCard(main: ViewPane, actionId: string, args: Args): boolean {
		this.flushReports();

		return this.line.send({
			type: 'run_action',
			paneId: main.id,
			resultId: main.resultId,
			actionId,
			args,
			isOnAnyCard: true,
		});
	}

	confirm(answer: 'yes' | 'no'): boolean {
		const pendingId = this.snapshot.view?.pendingId;

		if (!pendingId) {
			return false;
		}

		// A yes runs on what the pane said last: a report that withdraws the action must land first
		this.flushReports();

		return this.line.send({ type: 'confirm', answer, pendingId });
	}

	focus(groupId: string): boolean {
		return this.line.send({ type: 'focus', groupId });
	}

	close(paneId: string): boolean {
		return this.line.send({ type: 'close', paneId });
	}

	/**
	 * A pane's own fresh data. The pane shows it at once; the server hears its new description shortly after,
	 * batched with any other pane's, so a busy stream costs a few messages a second. False once the result is gone.
	 */
	report(paneId: string, resultId: string, data: unknown): boolean {
		if (!this.runtime.report(resultId, data)) {
			return false;
		}

		this.reports.mark(paneId, resultId);
		this.update({ dataVersion: this.snapshot.dataVersion + 1 });
		this.scheduleReports();

		return true;
	}

	private scheduleReports(): void {
		if (this.reportsScheduled) {
			return;
		}

		this.reportsScheduled = true;
		void this.wait(REPORT_FLUSH_MS).then(() => {
			this.reportsScheduled = false;
			this.flushReports();
		});
	}

	/**
	 * Sends what is due now. While disconnected nothing is sent and the panes stay due: the server reloads every
	 * pane on reconnect anyway. Intents flush first, so the server never decides on a pane's older description.
	 */
	private flushReports(): void {
		const panes = this.reports.collect((resultId) => this.runtime.describe(resultId));

		if (!panes.length || !this.line.send({ type: 'report', panes })) {
			return;
		}

		this.reports.sent(panes);

		// More panes than one message carries
		if (this.reports.hasDue) {
			this.scheduleReports();
		}
	}

	/** An announcement toast's Open: refused by the server once newer news replaced its target. */
	openAnnounced(announcementId: string): boolean {
		return this.line.send({ type: 'open_announced', announcementId });
	}

	/** With a depth (from a toast): only undoes if that step is still the latest. */
	undo(historyDepth?: number): boolean {
		return this.line.send({
			type: 'undo',
			...(historyDepth === undefined ? {} : { historyDepth }),
		});
	}

	/** The person is looking at this tab: news goes to the one looked at last. */
	seen(): boolean {
		return this.line.send({ type: 'seen' });
	}

	/** The page is on its device's screen, or no longer is: a phone with crew on it is not notified. */
	sayOnScreen(isOn: boolean): boolean {
		return this.line.send({ type: 'on_screen', on: isOn });
	}

	/** The page is looked at again, or no longer: its microphone may need opening again. */
	setLookedAt(isLookedAt: boolean): void {
		if (isLookedAt) {
			void this.voice.back();
		} else {
			this.voice.away();
		}
	}

	/** A chip: runs what it offers directly; the server refuses it once what it was made for has changed. */
	runSuggestion({ key, stamp }: Pick<Suggestion, 'key' | 'stamp'>): boolean {
		this.flushReports();

		return this.line.send({ type: 'run_suggestion', key, stamp });
	}

	/**
	 * A request in words, as if typed. `click` is for words a button stands for, not the person's own (they are
	 * never copied into verbatim text). False while disconnected, so the caller can keep what was typed.
	 */
	say(text: string, source: 'typed' | 'click' = 'typed'): boolean {
		return this.line.send({ type: 'say', text, source });
	}

	/**
	 * A dictation's own controls (`view.capture` is set while one runs): send what was dictated, which runs
	 * its action; drop it; or replace its text with what the person typed over it.
	 */
	sendDictation(): boolean {
		this.flushReports();

		return this.line.send({ type: 'dictation', op: 'send' });
	}

	cancelDictation(): boolean {
		return this.line.send({ type: 'dictation', op: 'cancel' });
	}

	/** False too when it is longer than a dictation holds: the caller keeps the words. */
	setDictation(text: string): boolean {
		const words = text.trim();

		return (
			words.length <= MAX_DICTATION_CHARS &&
			this.line.send({ type: 'dictation', op: 'set', text: words })
		);
	}

	/** Ends "stop listening" (`view.isPaused`). */
	listen(): boolean {
		return this.line.send({ type: 'listen' });
	}

	/**
	 * Holds across a drop: asked while disconnected, it takes effect once the server is back.
	 * isForDictation: only to write a message, so nothing said outside it is a request or sent.
	 */
	setVoice(on: boolean, { isForDictation = false } = {}): boolean {
		if (!on) {
			return this.endVoice(VOICE_OFF);
		}

		this.isVoiceWanted = true;
		this.isVoiceForDictation = isForDictation;
		this.voice.start();

		return this.askForVoice();
	}

	private askForVoice(): boolean {
		return this.line.send({
			type: 'voice',
			on: true,
			...(this.isVoiceForDictation ? { isForDictation: true } : {}),
		});
	}
}
