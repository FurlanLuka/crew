// The Voice OS tab's own server side with its AI providers scripted, for the UI tests: the real
// sessions, rules, dictation and news (src/os), a Jev that picks an action by the words it shares with
// its label, a Haiku that fills nothing, and an Omnio that hears what a test says. No keys, no network.
// What only draws (a turn line mid-word) is sent to the page as a frame, checked against the protocol.
import type { Keys } from '../../src/config.js';
import { createOs, type Os } from '../../src/os/os.js';
import type { JevClient } from '../../src/os/providers/jev.js';
import type { BrowserSocket } from '../../src/os/registry.js';
import { ANY, NO_ENTITY, NOT_MENTIONED } from '../../src/os/rules/decide.js';
import { PAUSE_MS } from '../../src/os/voice/hearing.js';
import type { OmnioSocketEvents, OmnioTransport } from '../../src/os/voice/omnio-socket.js';
import {
	type Announcement,
	type Capture,
	CLOSE_CODE,
	type ClientMessage,
	clientMessageSchema,
	type ServerMessage,
	serverMessageSchema,
	type WorkspaceView,
} from '../../src/shared/os-protocol.js';

const LATEST = 'Latest request (decide for this one): ';
export const TEST_KEYS: Keys = {
	soniox: 'test-soniox',
	jev: 'test-jev',
	anthropic: 'test-anthropic',
};
export const NO_KEYS: Keys = { soniox: null, jev: null, anthropic: null };
const IGNORED_WORDS = ['the', 'and', 'for', 'show', 'open'];

const toWords = (text: string): Set<string> =>
	new Set(
		text
			.toLowerCase()
			.replace(/[^a-z0-9 ]+/g, ' ')
			.split(' ')
			.filter((word) => word.length > 2 && !IGNORED_WORDS.includes(word)),
	);

// The action whose label shares the most words with the request; nothing shared is unsupported. Only
// actions are read (their keys name where they came from: "root.tasks"), and never their hints.
export const pickByWords = (request: string, criteria: Record<string, string | null>): string => {
	const asked = toWords(request);
	let best = { key: 'unsupported', score: 0 };

	for (const [key, label] of Object.entries(criteria)) {
		if (!key.includes('.')) {
			continue;
		}

		const words = toWords((label ?? '').replace(/ \(.*\)$/s, ''));
		const score = [...words].filter((word) => asked.has(word)).length;

		if (score > best.score) {
			best = { key, score };
		}
	}

	return best.key;
};

const certain = (choice: string) => ({ choice, confidence: 1, probabilities: { [choice]: 1 } });

const createWordsJev = (onAsk: () => void): JevClient => ({
	ask: async (state, questions) => {
		onAsk();

		const request = state.slice(state.lastIndexOf(LATEST) + LATEST.length);

		return Object.fromEntries(
			Object.entries(questions).map(([name, { criteria }]) => [
				name,
				certain(
					name === 'action'
						? pickByWords(request, criteria)
						: ([NO_ENTITY, NOT_MENTIONED, ANY].find((none) => none in criteria) ?? NO_ENTITY),
				),
			]),
		);
	},
});

export interface ScriptedOs {
	os: Os;
	switches: {
		// Voice is asked for and cannot start.
		isVoiceDown: boolean;
		// The keys set now: read again on every call, as crew's own are.
		keys: Keys;
	};
	// How often a provider that picks or words anything was asked.
	providerCalls: () => number;
	// Every frame a page sent, in order.
	received: ClientMessage[];
	// What pages said in words, by the test hook.
	said: () => string[];
	announce: (news: Announcement) => void;
	// The caption's phases, drawn as sent: words being heard, thought over, answered.
	hearing: (sessionId: string, words: string) => void;
	hearGrowing: (sessionId: string, utterance: string, gapMs?: number) => Promise<void>;
	thinking: (sessionId: string, heard: string) => void;
	sayTurn: (sessionId: string, heard: string, reply: string) => void;
	// One utterance through the voice line, as Omnio hears it and passes it on.
	speak: (heard: string) => Promise<void>;
	captureOf: (sessionId: string) => Capture | null;
	// The socket closes as a dropped network does: the page reconnects.
	drop: (sessionId: string) => void;
	end: (sessionId: string, reason: string) => void;
	// The page is told its protocol is older than the server's.
	outdate: (sessionId: string) => void;
	closeAll: (sessionId: string) => Promise<void>;
	stop: () => Promise<void>;
}

const VOICE_WAIT_MS = 5000;
const SILENCE = Buffer.alloc(960).toString('base64');
// A last word set off by a comma or a full stop was said after a pause: the hearing times it.
const LAST_WORD_APART = /^(.+[,.]) +\S+$/s;

export const createScriptedOs = ({ keys = TEST_KEYS }: { keys?: Keys } = {}): ScriptedOs => {
	const switches = { isVoiceDown: false, keys };
	const received: ClientMessage[] = [];
	const sockets = new Map<string, BrowserSocket>();
	const views = new Map<string, WorkspaceView>();
	const lines: OmnioSocketEvents[] = [];
	let calls = 0;
	let providerCalls = 0;

	const countCall = () => {
		providerCalls += 1;
	};

	const transport: OmnioTransport = {
		create: async () => {
			if (switches.isVoiceDown) {
				throw new Error('voice is down');
			}

			return { ws_url: 'wss://omnio.test', temp_api_key: 'temp', interaction_id: 'i1' };
		},
		open: (_interaction, events) => {
			const forget = () => {
				const at = lines.indexOf(events);

				if (at >= 0) {
					lines.splice(at, 1);
				}
			};

			queueMicrotask(() => {
				lines.push(events);
				events.onOpen();
			});

			let replies = 0;

			// Omnio answers each result in a sentence, said in 20 ms of silence, and the turn is over.
			const answer = (frame: string) => {
				const { type } = JSON.parse(frame) as { type: string };

				if (type === 'tool_result') {
					replies += 1;
					const index = replies;

					queueMicrotask(() => {
						for (const message of [
							{ type: 'message_audio', message_index: index, audio: SILENCE },
							{ type: 'message_text_end', text: 'Done.' },
							{ type: 'message_end', message_index: index },
						]) {
							events.onMessage(JSON.stringify(message));
						}
					});
				}
			};

			return {
				send: (data) => void (typeof data === 'string' && answer(data)),
				close: async () => forget(),
			};
		},
	};
	const real = createOs({
		readKeys: () => switches.keys,
		saveNote: () => undefined,
		canSimulate: true,
		providers: {
			jev: createWordsJev(countCall),
			haiku: {
				fill: async () => {
					countCall();

					return {};
				},
				reply: async () => {
					countCall();

					return '';
				},
			},
			transport,
		},
	});

	// The page's socket as the sessions see it: every state it is sent is kept.
	const watched = (sessionId: string, socket: BrowserSocket): BrowserSocket => {
		const known = sockets.get(sessionId) as (BrowserSocket & { inner?: BrowserSocket }) | undefined;

		if (known?.inner === socket) {
			return known;
		}

		const tapped: BrowserSocket & { inner: BrowserSocket } = {
			inner: socket,
			send: (data: string) => {
				const message = serverMessageSchema.parse(JSON.parse(data));

				if (message.type === 'state') {
					views.set(sessionId, message.view);
				}

				return socket.send(data);
			},
			close: (code, reason) => socket.close(code, reason),
		};

		return tapped;
	};

	const socketOf = (sessionId: string): BrowserSocket => {
		const socket = sockets.get(sessionId);

		if (!socket) {
			throw new Error(`no page is connected to session ${sessionId}`);
		}

		return socket;
	};

	const send = (sessionId: string, message: ServerMessage): void => {
		socketOf(sessionId).send(JSON.stringify(serverMessageSchema.parse(message)));
	};

	const turn = (
		sessionId: string,
		phase: 'listening' | 'thinking' | 'speaking',
		heard: string,
		reply = '',
	): void =>
		send(sessionId, {
			type: 'turn',
			// One id for the whole utterance.
			turnId: 'voice',
			phase,
			heard,
			reply,
			via: 'transcript',
			call: '',
		});

	const lineOpen = async (): Promise<OmnioSocketEvents> => {
		const deadline = Date.now() + VOICE_WAIT_MS;

		for (;;) {
			const line = lines.at(-1);

			if (line) {
				return line;
			}

			if (Date.now() > deadline) {
				throw new Error('voice never came on');
			}

			await Bun.sleep(20);
		}
	};

	const os: Os = {
		...real,
		socket: {
			open: (sessionId, socket) => {
				const tapped = watched(sessionId, socket);

				sockets.set(sessionId, tapped);
				real.socket.open(sessionId, tapped);
			},
			message: (sessionId, socket, raw) => {
				const parsed =
					typeof raw === 'string' ? clientMessageSchema.safeParse(JSON.parse(raw)) : null;

				if (parsed?.success) {
					received.push(parsed.data);
				}

				return real.socket.message(sessionId, watched(sessionId, socket), raw);
			},
			close: (sessionId, socket) => real.socket.close(sessionId, watched(sessionId, socket)),
		},
	};

	return {
		os,
		switches,
		providerCalls: () => providerCalls,
		received,
		said: () => received.flatMap((message) => (message.type === 'say' ? [message.text] : [])),
		announce: (news) => {
			if (!os.announce(news)) {
				throw new Error('no page to give the news to');
			}
		},
		hearing: (sessionId, words) => turn(sessionId, 'listening', words),
		hearGrowing: async (sessionId, utterance, gapMs = 60) => {
			const words = utterance.split(' ');

			for (let count = 1; count <= words.length; count++) {
				turn(sessionId, 'listening', words.slice(0, count).join(' '));
				await Bun.sleep(gapMs);
			}
		},
		thinking: (sessionId, heard) => turn(sessionId, 'thinking', heard),
		sayTurn: (sessionId, heard, reply) => turn(sessionId, 'speaking', heard, reply),
		speak: async (heard) => {
			const line = await lineOpen();
			const event = (message: Record<string, unknown>) => line.onMessage(JSON.stringify(message));

			const [, before] = heard.match(LAST_WORD_APART) ?? [];

			if (before) {
				event({ type: 'user_hearing', final: before, nonfinal: '' });
				await Bun.sleep(PAUSE_MS + 50);
				event({ type: 'user_hearing', final: heard, nonfinal: '' });
			}

			calls += 1;
			event({ type: 'user_message', text: heard });
			event({
				type: 'tool_call',
				call_id: `call-${calls}`,
				name: 'workspace',
				arguments: { request: heard },
			});
		},
		captureOf: (sessionId) => views.get(sessionId)?.capture ?? null,
		drop: (sessionId) => socketOf(sessionId).close(1012, 'dropped'),
		end: (sessionId, reason) => socketOf(sessionId).close(CLOSE_CODE.ENDED, reason),
		outdate: (sessionId) => socketOf(sessionId).close(CLOSE_CODE.OUTDATED, 'outdated'),
		closeAll: async (sessionId) => {
			// A main pane closes its group. Bounded: a close that changes nothing must fail, not spin.
			for (let left = 50; left > 0; left--) {
				const pane = views.get(sessionId)?.groups[0]?.panes[0];

				if (!pane) {
					return;
				}

				await real.socket.message(
					sessionId,
					socketOf(sessionId),
					JSON.stringify({ type: 'close', paneId: pane.id } satisfies ClientMessage),
				);
			}

			throw new Error('the workspace would not close');
		},
		stop: () => real.stop(),
	};
};
