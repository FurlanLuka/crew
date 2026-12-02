import { useCallback, useEffect, useRef, useState } from 'react';
import type { Action, ClientMessage, ServerMessage, State } from '../shared/protocol.js';
import { reduce } from '../state/reducer.js';
import { logPageFacts, setClientLogSink } from './client-log.js';

export type ConnectionStatus = 'connecting' | 'open' | 'unauthorized' | 'closed';

export interface AppliedServerMessage {
	state: State | null;
	shouldResync: boolean;
	// This tab's code cannot apply what the server sent: it predates the server's build.
	shouldReload?: true;
}

const OUTBOX_MESSAGES_KEPT = 20;
const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 8000;
const RELOAD_KEY = 'voiceos-reloaded-at';
// A reload that fetched the same stale code would loop; after one, fall back to resyncing.
const RELOAD_GAP_MS = 60_000;

interface ShouldReloadNowParams {
	lastReloadAt: number | null;
	now: number;
}

export const shouldReloadNow = ({ lastReloadAt, now }: ShouldReloadNowParams): boolean => {
	return lastReloadAt === null || now - lastReloadAt > RELOAD_GAP_MS;
};

export const shouldKeepWhileOffline = (message: ClientMessage): boolean => {
	// Clicks and typing are sent on reconnect; a dictation's press and release are moment-bound.
	return message.type === 'action' || message.type === 'utterance';
};

// knownServerId: the server this tab's page came from, once seen.
export const applyServerMessage = (
	state: State | null,
	message: ServerMessage,
	knownServerId: string | null = null,
): AppliedServerMessage => {
	if (message.type === 'snapshot') {
		// Reconnected to a restarted Voice OS: its page may be newer than this tab's.
		const isRestarted =
			knownServerId !== null &&
			message.serverId !== undefined &&
			message.serverId !== knownServerId;

		return {
			state: message.state,
			shouldResync: false,
			...(isRestarted ? { shouldReload: true as const } : {}),
		};
	}

	if (message.type !== 'input' || !state) {
		return { state, shouldResync: false };
	}

	if (message.stamped.seq <= state.seq) {
		return { state, shouldResync: false };
	}

	// A gap in seq means an input was missed: reopen for a fresh snapshot rather than guess.
	if (message.stamped.seq !== state.seq + 1) {
		return { state, shouldResync: true };
	}

	try {
		return { state: reduce(state, message.stamped).state, shouldResync: false };
	} catch (error) {
		// Unknown to this tab's code, or a bug in it: either way a fresh snapshot on the same code fails again.
		console.warn('input not applied', message.stamped.input.type, error);

		return { state, shouldResync: true, shouldReload: true };
	}
};

const reloadIfNotRecent = (): boolean => {
	const lastReloadAt = Number(sessionStorage.getItem(RELOAD_KEY)) || null;
	const now = Date.now();

	if (!shouldReloadNow({ lastReloadAt, now })) {
		console.warn('reloaded under a minute ago: resyncing instead');

		return false;
	}

	console.warn('reloading: this tab runs older code than the server');
	sessionStorage.setItem(RELOAD_KEY, String(now));
	location.reload();

	return true;
};

export const useConnection = () => {
	const [state, setState] = useState<State | null>(null);
	const [status, setStatus] = useState<ConnectionStatus>('connecting');
	const socket = useRef<WebSocket | null>(null);
	const outbox = useRef<ClientMessage[]>([]);
	const stateRef = useRef<State | null>(null);
	const serverIdRef = useRef<string | null>(null);
	// This tab's dictation, as the server reports it to this tab alone.
	const [dictationWords, setDictationWords] = useState<string | null>(null);
	// A fresh object each time, so the same words twice land twice; taken once by the box.
	const [keptDictation, setKeptDictation] = useState<KeptDictation | null>(null);
	const [serverError, setServerError] = useState<ServerError | null>(null);

	useEffect(() => {
		const lifetime = new AbortController();
		// Backs off across reconnects and resets once a socket opens.
		let retryDelayMs = FIRST_RETRY_MS;
		let isFirstOpen = true;

		const connect = () => {
			if (lifetime.signal.aborted) {
				return;
			}

			setStatus('connecting');
			const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
			const webSocket = new WebSocket(`${scheme}://${location.host}/ws`);
			webSocket.binaryType = 'arraybuffer';
			socket.current = webSocket;
			// Set on open: a socket that never opened was refused, not dropped.
			let hasOpened = false;

			const scheduleReconnect = () => {
				setStatus('closed');
				setTimeout(connect, retryDelayMs);
			};

			webSocket.onopen = () => {
				hasOpened = true;
				retryDelayMs = FIRST_RETRY_MS;
				setStatus('open');

				for (const message of outbox.current.splice(0)) {
					webSocket.send(JSON.stringify(message));
				}

				if (isFirstOpen) {
					isFirstOpen = false;
					void logPageFacts();
				}
			};

			webSocket.onmessage = (event) => {
				const message = JSON.parse(String(event.data)) as ServerMessage;

				if (message.type === 'dictation_words') {
					setDictationWords(message.text);

					return;
				}

				// The server clears the live words (dictation_words null) before it sends these.
				if (message.type === 'dictation_kept') {
					setKeptDictation({ text: message.text });

					return;
				}

				if (message.type === 'dictation_error') {
					setDictationWords(null);
					setServerError({ message: message.message });

					return;
				}

				// A message the gateway refused: this page's bug, not the developer's to act on.
				if (message.type === 'error') {
					console.warn('the server refused a message', message.message);

					return;
				}

				const {
					state: nextState,
					shouldResync,
					shouldReload,
				} = applyServerMessage(stateRef.current, message, serverIdRef.current);

				if (shouldReload && reloadIfNotRecent()) {
					return;
				}

				if (message.type === 'snapshot' && message.serverId) {
					serverIdRef.current = message.serverId;
				}

				if (shouldResync) {
					webSocket.close();

					return;
				}

				stateRef.current = nextState;
				setState(nextState);
			};

			webSocket.onclose = () => {
				socket.current = null;
				// The server drops a dictation whose tab went away: nothing more of it comes.
				setDictationWords(null);

				if (lifetime.signal.aborted) {
					return;
				}

				retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_MS);

				if (hasOpened) {
					scheduleReconnect();

					return;
				}

				// A refused upgrade: without the cookie, retrying cannot help until the link is reopened.
				fetch('/whoami')
					.then((response) => {
						if (response.status === 401) {
							setStatus('unauthorized');

							return;
						}

						scheduleReconnect();
					})
					.catch(() => {
						scheduleReconnect();
					});
			};
		};

		connect();

		return () => {
			lifetime.abort();
			socket.current?.close();
		};
	}, []);

	const send = useCallback((message: ClientMessage) => {
		if (socket.current?.readyState === WebSocket.OPEN) {
			socket.current.send(JSON.stringify(message));

			return;
		}

		if (shouldKeepWhileOffline(message)) {
			outbox.current = [...outbox.current, message].slice(-OUTBOX_MESSAGES_KEPT);
		}
	}, []);

	const dispatch = useCallback((action: Action) => send({ type: 'action', action }), [send]);

	useEffect(() => {
		setClientLogSink(send);

		return () => setClientLogSink(null);
	}, [send]);

	const sendBinary = useCallback((chunk: ArrayBuffer) => {
		if (socket.current?.readyState === WebSocket.OPEN) {
			socket.current.send(chunk);
		}
	}, []);

	const takeKept = useCallback(() => setKeptDictation(null), []);
	const dismissError = useCallback(() => setServerError(null), []);
	const dictationFeed: DictationFeed = {
		words: dictationWords,
		kept: keptDictation,
		error: serverError,
		takeKept,
		dismissError,
	};

	return {
		state,
		status,
		send,
		dispatch,
		sendBinary,
		dictationFeed,
	};
};

export interface KeptDictation {
	text: string;
}

// A fresh object each time, so the same refusal twice shows twice.
export interface ServerError {
	message: string;
}

/** What the server tells this tab alone about its dictation, and the box's ways to settle it. */
export interface DictationFeed {
	words: string | null;
	kept: KeptDictation | null;
	error: ServerError | null;
	// The box took the kept words: a box mounted later never takes them again.
	takeKept: () => void;
	dismissError: () => void;
}
