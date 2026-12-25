import { createLogger } from '../../log.js';
import { ProviderKeyError } from '../providers/provider-key.js';
import type { OmnioSocket, OmnioTransport } from './omnio-socket.js';

const log = createLogger('os');

/** Names one socket's life: work that waited checks it is still the line it began on. */
export type LineToken = OmnioSocket;

interface VoiceLineOptions {
	transport: OmnioTransport;
	// Read per start: a key saved while crew runs works without a restart.
	readKey: () => string | null;
	/** What the interaction is created with */
	bodyOf: () => string;
	onConnecting: () => void;
	onOpen: () => void;
	onFrame: (data: string) => void;
	onError: () => void;
	/** The service ended it on its own; a `stop` is not reported */
	onEnd: () => void;
}

/** Holds at most one interaction, however fast voice is turned on and off: each one open is billed. */
export class VoiceLine {
	private socket: OmnioSocket | null = null;
	private starting: Promise<void> | null = null;
	/** Moves with every stop, so an attempt made before it knows it is stale */
	private generation = 0;
	private isWanted = false;
	private readonly closing = new Set<Promise<void>>();

	constructor(private readonly options: VoiceLineOptions) {}

	/** On, or still opening */
	get isOn(): boolean {
		return this.socket !== null;
	}

	get token(): LineToken | null {
		return this.socket;
	}

	/** Starts one interaction; concurrent starts share it. */
	start(): Promise<void> {
		this.isWanted = true;

		if (this.socket) {
			return Promise.resolve();
		}

		this.starting ??= this.connectWhileWanted();

		return this.starting;
	}

	stop(): void {
		this.isWanted = false;
		this.generation += 1;
		const { socket } = this;

		this.socket = null;

		if (socket) {
			this.end(socket);
		}
	}

	/** Every interaction this line opened has ended. */
	async whenEnded(): Promise<void> {
		await this.starting?.catch(() => undefined);
		await Promise.all(this.closing);
	}

	sendJson(message: Record<string, unknown>): void {
		this.socket?.send(JSON.stringify(message));
	}

	sendAudio(bytes: Uint8Array<ArrayBuffer>): void {
		this.socket?.send(bytes);
	}

	private async connectWhileWanted(): Promise<void> {
		try {
			// on → off → on while connecting: the aborted attempt hands over to the latest wish
			while (this.isWanted && !this.socket) {
				await this.connect(this.generation);
			}
		} finally {
			this.starting = null;
		}
	}

	private async connect(generation: number): Promise<void> {
		const { transport, readKey, bodyOf, onConnecting } = this.options;

		try {
			const key = readKey();

			if (!key) {
				throw new ProviderKeyError('Soniox', 'missing');
			}

			onConnecting();
			const interaction = await transport.create(key, bodyOf());

			if (generation === this.generation) {
				this.open(interaction);

				return;
			}

			log.info('voice was turned off while connecting');
			this.end(
				transport.open(interaction, {
					onOpen: () => undefined,
					onMessage: () => undefined,
					onError: () => undefined,
					onClose: () => undefined,
				}),
			);
		} catch (error) {
			// A stale attempt's failure is nobody's: the latest wish gets its own
			if (generation === this.generation) {
				this.isWanted = false;
				throw error;
			}
		}
	}

	private open(interaction: Parameters<OmnioTransport['open']>[0]): void {
		const { transport, onOpen, onFrame, onError, onEnd } = this.options;

		const whenCurrent =
			<A extends unknown[]>(run: (...args: A) => void) =>
			(...args: A): void => {
				if (this.socket === socket) {
					run(...args);
				}
			};

		const socket: OmnioSocket = transport.open(interaction, {
			onOpen: whenCurrent(() => {
				log.info('voice connected', { interactionId: interaction.interaction_id });
				onOpen();
			}),
			onMessage: whenCurrent(onFrame),
			onError: whenCurrent((message: string) => {
				log.warn('voice line error', {
					interactionId: interaction.interaction_id,
					error: message,
				});
				onError();
			}),
			onClose: whenCurrent(() => {
				this.socket = null;
				this.isWanted = false;
				log.info('voice line closed');
				onEnd();
			}),
		});

		this.socket = socket;
	}

	private end(socket: OmnioSocket): void {
		const closing = socket.close().finally(() => this.closing.delete(closing));

		this.closing.add(closing);
	}
}
