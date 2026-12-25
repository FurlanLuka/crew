// The browser's line to its Voice OS session on crew's server: the session made or found again, its
// socket, and coming back after a drop. What the frames mean is session-client.ts's.
import {
	type ClientMessage,
	PROTOCOL_VERSION,
	type Manifest,
} from '../../../shared/os-protocol.js';
import { safeJson } from '../../../shared/safe-json.js';
import {
	backoffMs,
	type CreateOutcome,
	closeOutcomeOf,
	createOutcomeOf,
	endedNoticeOf,
} from './client-folds.js';

/**
 * `replaced`: this session is open in another tab; `outdated`: crew's server speaks a newer protocol;
 * `refused`: it will not open a session (a key is missing); `ended`: it ended this one on purpose. The
 * last two stay until `reset`, with the reason in `notice`. `stopped`: `stop` was called, until `start`
 */
export type ConnectionStatus =
	| 'connecting'
	| 'open'
	| 'reconnecting'
	| 'replaced'
	| 'outdated'
	| 'refused'
	| 'ended'
	| 'stopped';

export interface ConnectionChange {
	status: ConnectionStatus;
	/** The server's sentence for the person while `refused` or `ended` */
	notice?: string;
	/** What was on screen belonged to a session that is gone: nothing of it stays clickable */
	isGone?: boolean;
}

const SESSIONS_PATH = '/api/v1/os/sessions';
const SOCKET_PATH = '/ws/os';
const STORAGE_KEY = 'voiceos.os.session';

const readStoredId = (): string | null => {
	try {
		return localStorage.getItem(STORAGE_KEY);
	} catch {
		return null;
	}
};

const storeId = (id: string | null): void => {
	try {
		if (id === null) {
			localStorage.removeItem(STORAGE_KEY);
		} else {
			localStorage.setItem(STORAGE_KEY, id);
		}
	} catch {
		// Private windows can refuse storage: the session just won't outlive the page
	}
};

interface SessionConnectionOptions {
	/** The page's own origin: crew's server */
	origin: string;
	manifest: () => Manifest;
	wait: (ms: number) => Promise<void>;
	onFrame: (raw: string) => void;
	onChange: (change: ConnectionChange) => void;
	/** The socket went away: whatever was live on it (voice) is over */
	onDown: () => void;
}

export class SessionConnection {
	private readonly options: SessionConnectionOptions;
	private socket: WebSocket | null = null;
	private current: string | null = null;
	private retry = 0;
	/** Bumped by reset and stop: reconnects scheduled before it stand down */
	private epoch = 0;

	constructor(options: SessionConnectionOptions) {
		this.options = options;
	}

	get sessionId(): string | null {
		return this.current;
	}

	get isOpen(): boolean {
		return this.socket?.readyState === WebSocket.OPEN;
	}

	async start(): Promise<void> {
		const { epoch } = this;
		const id = readStoredId() ?? (await this.createSession());

		if (id && epoch === this.epoch) {
			this.adopt(id);
			this.open();
		}
	}

	/** Disconnects until `start`: the session stays on the server, so `start` picks it up where it was. */
	stop(): void {
		this.drop();
		this.options.onChange({ status: 'stopped' });
	}

	/** A fresh session: the old one stays on the server until it goes idle and is forgotten. */
	async reset(): Promise<void> {
		storeId(null);
		this.drop();
		const { epoch } = this;

		this.options.onChange({ status: 'connecting', isGone: true });
		const id = await this.createSession();

		// A newer reset owns the connection: this one's session is simply never used
		if (id && epoch === this.epoch) {
			this.adopt(id);
			this.open();
		}
	}

	/** Takes the session back from another tab. */
	takeOver(): void {
		this.options.onChange({ status: 'connecting' });
		this.open();
	}

	/** False while disconnected: nothing is queued to run later against a changed screen. */
	send(message: ClientMessage): boolean {
		if (!this.isOpen) {
			return false;
		}

		this.socket?.send(JSON.stringify(message));

		return true;
	}

	sendAudio(pcm: ArrayBuffer): void {
		if (this.isOpen) {
			this.socket?.send(pcm);
		}
	}

	private drop(): void {
		this.epoch += 1;
		this.options.onDown();
		const old = this.socket;

		// Let go first: its close is then nobody's drop to reconnect from
		this.socket = null;
		old?.close();
	}

	private adopt(id: string): void {
		this.current = id;
		storeId(id);
	}

	/**
	 * Retries with backoff until crew's server answers: a restart must not leave the page stuck. Null when
	 * its answer is a final no; the page then shows why and waits for `reset`.
	 */
	private async createSession(): Promise<string | null> {
		const { epoch } = this;

		for (let attempt = 0; epoch === this.epoch; attempt++) {
			const outcome = await this.requestSession();

			if (outcome.kind === 'created') {
				return outcome.sessionId;
			}

			if (outcome.kind === 'refused') {
				// A reset since this create was sent owns the page's state now
				if (epoch === this.epoch) {
					this.options.onChange({ status: 'refused', notice: outcome.message, isGone: true });
				}

				return null;
			}

			await this.options.wait(backoffMs(attempt));
		}

		return null;
	}

	private async requestSession(): Promise<CreateOutcome> {
		try {
			const response = await fetch(`${this.options.origin}${SESSIONS_PATH}`, { method: 'POST' });

			return createOutcomeOf(response.status, safeJson(await response.text()));
		} catch {
			// Out of reach: asked again after a wait
			return { kind: 'retry' };
		}
	}

	private open(): void {
		const { current: id } = this;

		if (!id) {
			return;
		}

		const socket = new WebSocket(
			`${this.options.origin.replace(/^http/, 'ws')}${SOCKET_PATH}/${id}`,
		);
		let wasOpen = false;

		this.socket = socket;

		socket.onopen = () => {
			wasOpen = true;
			this.retry = 0;
			this.send({
				type: 'hello',
				protocolVersion: PROTOCOL_VERSION,
				manifest: this.options.manifest(),
			});
			this.options.onChange({ status: 'open' });
		};

		socket.onmessage = (event) => {
			if (this.socket === socket && typeof event.data === 'string') {
				this.options.onFrame(event.data);
			}
		};

		socket.onclose = (event) => {
			if (this.socket === socket) {
				this.closed(event, wasOpen);
			}
		};
	}

	private closed({ code, reason }: CloseEvent, wasOpen: boolean): void {
		this.options.onDown();
		const outcome = closeOutcomeOf(code);

		// Another tab took this session over, or the page is too old: stop rather than fight it
		if (outcome === 'replaced' || outcome === 'outdated') {
			this.options.onChange({ status: outcome });

			return;
		}

		// Ended on purpose: the id is dead, and coming back is the person's choice (`reset`)
		if (outcome === 'ended') {
			storeId(null);
			this.current = null;
			this.options.onChange({ status: 'ended', notice: endedNoticeOf(reason), isGone: true });

			return;
		}

		this.options.onChange({ status: 'reconnecting' });
		const { epoch } = this;

		void this.options.wait(backoffMs(this.retry++)).then(() => this.reopen(wasOpen, epoch));
	}

	/** Never opened can mean crew's server forgot this session, or is down: ask before dropping the id. */
	private async reopen(wasOpen: boolean, epoch: number): Promise<void> {
		if (epoch !== this.epoch) {
			return;
		}

		if (!wasOpen && this.current && (await this.isForgotten(this.current))) {
			const id = await this.createSession();

			if (!id || epoch !== this.epoch) {
				return;
			}

			this.adopt(id);
		}

		if (epoch === this.epoch) {
			this.open();
		}
	}

	private async isForgotten(id: string): Promise<boolean> {
		try {
			return (await fetch(`${this.options.origin}${SESSIONS_PATH}/${id}`)).status === 404;
		} catch {
			return false;
		}
	}
}
