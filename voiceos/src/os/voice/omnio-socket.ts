// How the relay reaches Omnio, Soniox's voice service: the call that creates an interaction, and its socket.
import { z } from 'zod';
import { isKeyRefusal, ProviderKeyError } from '../providers/provider-key.js';

const OMNIO_URL = 'https://api.soniox.com/v1/interactions';

// A hung create fails, and voice can be asked for again.
const CREATE_TIMEOUT_MS = 10_000;
const OPEN_TIMEOUT_MS = 10_000;

const interactionSchema = z.object({
	ws_url: z.string(),
	temp_api_key: z.string(),
	interaction_id: z.string(),
});
export type OmnioInteraction = z.infer<typeof interactionSchema>;

export interface OmnioSocketEvents {
	onOpen: () => void;
	/** A text frame; binary ones are not for the relay */
	onMessage: (data: string) => void;
	onError: (message: string) => void;
	onClose: () => void;
}

export interface OmnioSocket {
	/** Frames sent before it opens wait for it */
	send: (data: string | Uint8Array<ArrayBuffer>) => void;
	/** Resolves once Omnio's side has ended too: an interaction left open keeps billing */
	close: () => Promise<void>;
}

/** The smallest surface the relay needs, so specs can stand in for Omnio. */
export interface OmnioTransport {
	create: (apiKey: string, body: string) => Promise<OmnioInteraction>;
	open: (interaction: OmnioInteraction, events: OmnioSocketEvents) => OmnioSocket;
}

export const createInteraction = async (
	apiKey: string,
	body: string,
	fetchFn: typeof fetch = fetch,
): Promise<OmnioInteraction> => {
	const response = await fetchFn(OMNIO_URL, {
		method: 'POST',
		headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
		body,
		signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
	});

	if (isKeyRefusal(response.status)) {
		throw new ProviderKeyError('Soniox', 'refused');
	}

	if (!response.ok) {
		throw new Error(`the voice service answered ${response.status}`);
	}

	return interactionSchema.parse(await response.json());
};

/** Bun's client socket takes headers; the browser type it is given here does not know them. */
const HeaderSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

export const openOmnioSocket = (
	{ ws_url, temp_api_key }: OmnioInteraction,
	events: OmnioSocketEvents,
	openTimeoutMs = OPEN_TIMEOUT_MS,
): OmnioSocket => {
	const socket = new HeaderSocket(ws_url, {
		headers: { authorization: `Bearer ${temp_api_key}` },
	});
	const { promise: ended, resolve: end } = Promise.withResolvers<void>();
	let waiting: (string | Uint8Array<ArrayBuffer>)[] = [];
	let isClosing = false;
	let hasEnded = false;

	const finish = () => {
		clearTimeout(tooLong);

		if (!hasEnded) {
			hasEnded = true;
			end();
			events.onClose();
		}
	};

	// A handshake nobody answers never closes by itself, and voice would say "connecting" for good
	const tooLong = setTimeout(() => {
		events.onError('the socket did not open in time');
		finish();
		socket.close();
	}, openTimeoutMs);

	socket.onopen = () => {
		clearTimeout(tooLong);

		// Closed mid-handshake: that may never reach Omnio, so it opens first and then ends cleanly
		if (isClosing) {
			socket.close();

			return;
		}

		events.onOpen();

		for (const data of waiting) {
			socket.send(data);
		}

		waiting = [];
	};

	socket.onmessage = ({ data }) => {
		if (typeof data === 'string') {
			events.onMessage(data);
		}
	};

	socket.onerror = (event) => {
		if (!hasEnded) {
			events.onError('message' in event ? String(event.message) : 'the socket failed');
		}
	};

	socket.onclose = finish;

	return {
		send: (data) => {
			if (socket.readyState === WebSocket.OPEN) {
				socket.send(data);
			} else if (socket.readyState === WebSocket.CONNECTING) {
				waiting.push(data);
			}
		},
		close: () => {
			isClosing = true;

			if (socket.readyState === WebSocket.OPEN) {
				socket.close();
			}

			return ended;
		},
	};
};

export const OMNIO: OmnioTransport = {
	create: (apiKey, body) => createInteraction(apiKey, body),
	open: (interaction, events) => openOmnioSocket(interaction, events),
};
