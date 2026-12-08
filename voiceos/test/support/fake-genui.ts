// A generative-ui session server small enough to read, for the Voice OS tab's UI tests: it speaks the
// protocol of @furlanluka/gen-ui-workspace (every frame it sends is parsed with that package's own
// schema first) and keeps a screen as the real one does (fake-genui-screen.ts): it runs only chips it
// offered, holds a confirmation until yes or cancel, refuses a click made for an older result, says a
// final change is final, follows a redirect once, and opens news. Words pick an action by the words
// they share with its label: no model, no keys. A dictated param opens a dictation as the protocol
// defines it: every utterance is text for the field until "send", "cancel" or "undo that" said alone
// or a trailing ", send", a spoken command clearly meant still runs, the `dictation` message is its
// buttons and box, `view.capture` shows it, and it ends when its pane does, or another pane becomes
// the one in use. With voice on, words that clearly mean no command open the active pane's dictated
// field by default (0.3.1). Every click gets its own turn back, as the real one
// sends it. Its switches stand in for the server refusing or ending a session, refusing the page's
// origin, being newer than the page, slow, or out of voice. Each rule copied from the real server
// names the file of generative-ui's server it mirrors.
import {
	type ActionSpec,
	type Args,
	CLOSE_CODE,
	CLOSE_TOOL,
	type ClientMessage,
	clientMessageSchema,
	dictatedParamOf,
	type Manifest,
	PROTOCOL_VERSION,
	type ServerMessage,
	serverMessageSchema,
	type ToolRunResult,
} from '@furlanluka/gen-ui-workspace/protocol';
import type { Server, ServerWebSocket } from 'bun';
import { randomBytes } from 'node:crypto';
import {
	acceptedArgs,
	activeAfterClose,
	close,
	type Dictation,
	dictatedActionOf,
	defaultDictationOf,
	isLabelAlone,
	dictatedWordsOf,
	dictationStep,
	type Group,
	isInCentre,
	isMissingWords,
	nextId,
	type Pane,
	type Pending,
	pickByWords,
	pickClearly,
	piecesOf,
	place,
	suggestionsOf,
	textOf,
	toView,
} from './fake-genui-screen.js';

interface ExecuteOptions {
	isConfirmed?: boolean;
	source?: 'click' | 'typed' | 'transcript';
	// Words said along with the request: a dictation it opens starts with them.
	dictated?: string;
}

// client-dispatch.ts brokenResultRequestId.
const brokenResultRequestId = (frame: unknown): string | null =>
	frame !== null &&
	typeof frame === 'object' &&
	'type' in frame &&
	frame.type === 'tool_result' &&
	'requestId' in frame &&
	typeof frame.requestId === 'string'
		? frame.requestId
		: null;

// What came of a click, for the turn that answers it (outcome.ts): its speech and, when refused or
// asked again, why.
interface Said {
	speech: string;
	call: string;
}

const QUIET: Said = { speech: '', call: '' };

// browser-link.ts RUN_TOOL_TIMEOUT_MS: a tool run the browser never answers fails after this.
const RUN_TOOL_TIMEOUT_MS = 10_000;

// outcome.ts SPOKEN.
const STALE_CLICK = 'That changed before your click landed.';
const OWN_WORDS = 'What should it say?';

// account-rules.ts MESSAGES.origin, said when a key is used from a page it was not made for.
const ORIGIN_REFUSED = 'This workspace is not available from this page.';

interface Step {
	groups: Group[];
	active: string | null;
	// A change that cannot be undone: undo says so instead.
	isFinal: boolean;
}

interface Session {
	id: string;
	socket: ServerWebSocket<{ sessionId: string }> | null;
	manifest: Manifest;
	groups: Group[];
	active: string | null;
	history: Step[];
	pending: Pending | null;
	waiting: Map<string, (result: ToolRunResult | null) => void>;
	// The news whose Open still works: its view.
	announced: Map<string, { tool: string; args: Args }>;
	dictation: Dictation | null;
	// Voice is on: only then does the active pane take words as dictation by default.
	isVoiceOn: boolean;
}

export interface FakeGenuiSwitches {
	// A new session is refused with this sentence (a wrong key, a limit).
	refuse: string | null;
	// Session creates wait this long first.
	createDelayMs: number;
	// The page's protocol version is not one it accepts.
	isNewer: boolean;
	// Voice is asked for and fails with this sentence.
	voiceFails: string | null;
	// The page origins the key was made for; null: any.
	allowedOrigins: string[] | null;
	// How long a tool run waits for the browser.
	toolTimeoutMs: number;
}

export interface FakeGenui {
	url: string;
	token: string;
	switches: FakeGenuiSwitches;
	// Every frame the browser sent, in order.
	received: ClientMessage[];
	// What the browser said in words.
	said: string[];
	// Every session create asked for, refused ones too.
	createsAsked: () => number;
	sessionIds: () => string[];
	// News, as /announce gives it once a quiet moment comes; open: the view its Open brings up.
	announce: (
		sessionId: string,
		news: { id: string; text: string; open?: { tool: string; args: Args } },
	) => void;
	// A spoken request and Voice OS's reply, as the caption above the box shows them.
	sayTurn: (sessionId: string, heard: string, reply: string) => void;
	// Words being heard right now, not final yet: the caption's listening phase.
	hearing: (sessionId: string, words: string) => void;
	// An utterance heard as the real server sends it: a listening turn per word, each carrying every
	// word so far, gapMs apart.
	hearGrowing: (sessionId: string, utterance: string, gapMs?: number) => Promise<void>;
	// The utterance taken and being thought over.
	thinking: (sessionId: string, heard: string) => void;
	// One utterance, heard whole: a request, or during a dictation its text or one of its commands.
	speak: (sessionId: string, heard: string) => Promise<void>;
	// The dictation the session holds, if any.
	dictationOf: (sessionId: string) => Dictation | null;
	// Ends the socket the way a dropped network does: the browser reconnects.
	drop: (sessionId: string) => void;
	// Ends the session on purpose, with the sentence the page shows.
	end: (sessionId: string, reason: string) => void;
	// Loads every pane of the session again, as after a reconnect.
	reloadAll: (sessionId: string) => Promise<void>;
	stop: () => void;
}

export const startFakeGenui = ({
	token = 'test-genui-key',
}: {
	token?: string;
} = {}): FakeGenui => {
	const sessions = new Map<string, Session>();
	const received: ClientMessage[] = [];
	const said: string[] = [];
	const switches: FakeGenuiSwitches = {
		refuse: null,
		createDelayMs: 0,
		isNewer: false,
		voiceFails: null,
		allowedOrigins: null,
		toolTimeoutMs: RUN_TOOL_TIMEOUT_MS,
	};
	let createsAsked = 0;

	const send = (session: Session, message: ServerMessage): void => {
		session.socket?.send(JSON.stringify(serverMessageSchema.parse(message)));
	};

	const kindOf = (session: Session, tool: string) =>
		session.manifest.tools.find((each) => each.name === tool);

	const slotOf = (session: Session) => (tool: string) => kindOf(session, tool)?.slot ?? tool;

	const screenOf = (session: Session) => ({
		groups: session.groups,
		active: session.active,
		pending: session.pending,
		historyDepth: session.history.length,
		roots: session.manifest.roots,
		dictation: session.dictation,
	});

	// A dictation's pane closed, parked, no longer offering it, or another pane active: it ends, and
	// text it had goes with a toast, so speech never lands somewhere unseen.
	const dropStaleDictation = (session: Session): void => {
		const dictation = session.dictation;

		if (!dictation || dictatedActionOf(session, dictation)) {
			return;
		}

		session.dictation = null;

		if (dictation.pieces.length) {
			toast(session, 'Dictation ended: the pane it was for changed.');
		}
	};

	const push = (session: Session): void => {
		dropStaleDictation(session);
		send(session, {
			type: 'state',
			view: toView(screenOf(session)),
			retain: session.groups.flatMap((group) => group.panes.map((pane) => pane.resultId)),
			turnId: null,
		});
	};

	const reply = (
		session: Session,
		heard: string,
		text: string,
		via: 'typed' | 'click',
		call = '',
	): void =>
		send(session, {
			type: 'turn',
			turnId: nextId('u'),
			phase: 'idle',
			heard,
			reply: text,
			via,
			call,
		});

	// client-dispatch.ts clicked: a click takes the same path as voice, and the dock shows it as a turn.
	const clicked = async (session: Session, label: string, run: () => Promise<Said>) => {
		const outcome = await run();

		send(session, {
			type: 'turn',
			turnId: nextId('t'),
			phase: 'speaking',
			heard: label,
			reply: outcome.speech,
			via: 'click',
			call: outcome.call,
		});
	};

	// The hosted server's turn while an utterance is heard: one turn id for the whole utterance.
	const listeningTurn = (heard: string): ServerMessage => ({
		type: 'turn',
		turnId: 'voice',
		phase: 'listening',
		heard,
		reply: '',
		via: 'transcript',
		call: '',
	});

	const toast = (session: Session, text: string): void =>
		send(session, {
			type: 'toast',
			id: nextId('t'),
			text,
			undoable: false,
			historyDepth: session.history.length,
		});

	// A run the browser never answers fails at the timeout (browser-link.ts run).
	const runTool = (session: Session, tool: string, args: Args) =>
		new Promise<{ resultId: string; result: ToolRunResult | null }>((resolve) => {
			const requestId = nextId('q');
			const resultId = nextId('r');
			const timer = setTimeout(() => {
				session.waiting.delete(requestId);
				resolve({ resultId, result: null });
			}, switches.toolTimeoutMs);

			session.waiting.set(requestId, (result) => {
				clearTimeout(timer);
				resolve({ resultId, result });
			});
			send(session, { type: 'run_tool', requestId, turnId: null, resultId, tool, args });
		});

	const record = (session: Session, isFinal = false): void => {
		session.history.push({
			groups: session.groups.map((group) => ({ ...group, panes: [...group.panes] })),
			active: session.active,
			isFinal,
		});
	};

	// workspace-rules.ts setActive: only a pane in the centre can be the one in use.
	const setActive = (session: Session, paneId: string): void => {
		if (isInCentre(session.groups, paneId)) {
			session.active = paneId;
		}
	};

	const loadView = async (session: Session, tool: string, args: Args): Promise<Pane | null> => {
		const { resultId, result } = await runTool(session, tool, args);

		if (result?.kind !== 'view') {
			return null;
		}

		// A redirect is followed once, in the same place.
		if (result.result.redirect) {
			return loadView(session, result.result.redirect.tool, result.result.redirect.args);
		}

		return { id: nextId('p'), tool, args, resultId, result: result.result, stale: false };
	};

	// A load that fails keeps what the pane last showed, marked stale.
	const reload = async (session: Session, pane: Pane): Promise<void> => {
		const { resultId, result } = await runTool(session, pane.tool, pane.args);

		if (result?.kind === 'view') {
			pane.resultId = resultId;
			pane.result = result.result;
			pane.stale = false;
		} else {
			pane.stale = true;
		}
	};

	const reloadAll = async (session: Session): Promise<void> => {
		for (const pane of session.groups.flatMap((group) => group.panes)) {
			await reload(session, pane);
		}
	};

	const open = async (
		session: Session,
		tool: string,
		args: Args,
		placement: string,
		from: string | null,
	) => {
		const pane = await loadView(session, tool, args);

		if (!pane) {
			toast(session, "Couldn't open that.");

			return;
		}

		record(session);
		session.groups = place(session.groups, pane, placement, from, slotOf(session));
		// The pane just opened is the one in use, wherever it went (workspace-rules.ts place).
		session.active = pane.id;
		push(session);
	};

	// What came of a run: a refused one keeps a dictation's text for another try.
	type Ran = { ran: 'done' | 'refused' | 'other' } & Said;

	const other = (said: Said = QUIET): Ran => ({ ran: 'other', ...said });

	const execute = async (
		session: Session,
		action: ActionSpec,
		paneId: string | null,
		args: Args,
		{ isConfirmed = false, source = 'click', dictated = '' }: ExecuteOptions = {},
	): Promise<Ran> => {
		const field = dictatedParamOf({ ...action, args });
		const onScreen = session.groups[0]?.panes.some(
			(pane) => pane.id === paneId && pane.result.actions.some((each) => each.id === action.id),
		);

		// Its words are still to come: the field opens for them, starting with any said along with the
		// request, and "send" runs the action. The pane dictated into is the one in use (session.ts).
		if (field && paneId && onScreen) {
			session.dictation = { paneId, actionId: action.id, field, pieces: piecesOf(dictated) };
			session.pending = null;
			setActive(session, paneId);
			push(session);

			if (source !== 'click') {
				reply(session, '', 'Go ahead.', 'typed');
			}

			return other();
		}

		if (action.confirm && !isConfirmed) {
			session.pending = { id: nextId('c'), action, paneId, args };

			if (paneId) {
				setActive(session, paneId);
			}

			push(session);

			return other();
		}

		session.pending = null;

		if (action.tool === CLOSE_TOOL) {
			record(session);
			session.groups = paneId ? close(session.groups, paneId) : session.groups;
			session.active = activeAfterClose(session.groups);
			push(session);

			return other();
		}

		if (kindOf(session, action.tool)?.kind !== 'mutation') {
			await open(session, action.tool, args, action.placement, paneId);

			return other();
		}

		const { result } = await runTool(session, action.tool, args);
		const outcome = result?.kind === 'mutation' ? result.result : null;

		if (!outcome) {
			toast(session, "That didn't work.");
			push(session);

			return { ran: 'refused', speech: "That didn't work.", call: 'TOOL_FAILED' };
		}

		if (outcome.status === 'done') {
			// No undo of its own: the step is final, and undo says so.
			record(session, !outcome.undo);

			if (outcome.open && paneId) {
				const opened = await loadView(session, outcome.open.tool, outcome.open.args);

				if (opened) {
					session.groups = place(session.groups, opened, 'replace', paneId, slotOf(session));
					session.active = opened.id;
				}
			}

			toast(session, outcome.toast ?? outcome.speech);
		} else {
			const source = session.groups
				.flatMap((group) => group.panes)
				.find((pane) => pane.id === paneId);

			if (source) {
				await reload(session, source);
			}

			toast(session, outcome.speech);
		}

		push(session);

		return outcome.status === 'done'
			? { ran: 'done', speech: outcome.speech, call: '' }
			: { ran: 'refused', speech: outcome.speech, call: 'CONFLICT' };
	};

	// Runs the action with the dictated text, as a request that carried those words would.
	const sendDictation = async (
		session: Session,
		source: ExecuteOptions['source'],
	): Promise<Said> => {
		const dictation = session.dictation;
		const found = dictation && dictatedActionOf(session, dictation);

		if (!dictation || !found) {
			return QUIET;
		}

		const text = textOf(dictation);

		if (!text) {
			return { speech: 'There is nothing to send yet.', call: '' };
		}

		session.dictation = null;
		const ran = await execute(
			session,
			found.action,
			found.pane.id,
			{ ...found.action.args, [dictation.field]: text },
			{ source },
		);

		// Not sent: the words are still the person's.
		if (ran.ran === 'refused' && !session.dictation && dictatedActionOf(session, dictation)) {
			session.dictation = dictation;
			push(session);
		}

		return ran;
	};

	const cancelDictation = (session: Session): Said => {
		session.dictation = null;
		push(session);

		return { speech: 'Cancelled.', call: '' };
	};

	const sendAndSay = async (session: Session, source: ExecuteOptions['source']) => {
		const said = await sendDictation(session, source);

		if (said.speech) {
			reply(session, '', said.speech, 'typed');
		}
	};

	// A spoken command clearly meant. The dictated action is a candidate like any other, as on the
	// real server (observer.rs): words that pick it, or tie with it, are its text, never a command.
	const clearCommandOf = (session: Session, heard: string, dictated: { actionId: string }) => {
		const picked = pickClearly(heard, candidates(session));

		return picked && picked.action.id !== dictated.actionId ? picked : null;
	};

	// Said or typed during a dictation: one more piece of its text, or one of its commands. True when
	// the words were the field's (text or one of its commands), false when they ran a command.
	const dictate = async (
		session: Session,
		dictation: Dictation,
		heard: string,
		source: ExecuteOptions['source'],
	): Promise<boolean> => {
		const step = dictationStep(dictation, heard);
		const command =
			source === 'transcript' && step.kind === 'append'
				? clearCommandOf(session, heard, dictation)
				: null;

		if (command) {
			reply(session, heard, command.action.label, 'typed');
			await execute(session, command.action, command.paneId, command.action.args, { source });

			return false;
		}

		switch (step.kind) {
			case 'send':
				await sendAndSay(session, source);

				return true;
			case 'append_send':
				session.dictation = { ...dictation, pieces: [...dictation.pieces, step.piece] };
				push(session);
				await sendAndSay(session, source);

				return true;
			case 'cancel':
				reply(session, '', cancelDictation(session).speech, 'typed');

				return true;
			case 'undo':
				session.dictation = { ...dictation, pieces: dictation.pieces.slice(0, -1) };
				break;
			case 'append':
				session.dictation = { ...dictation, pieces: [...dictation.pieces, step.piece] };
				break;
			case 'ignore':
				return true;
		}

		push(session);

		return true;
	};

	// Words as a request: the action they pick, the rest of them its dictation's start. Spoken with
	// voice on and no command clearly meant, the active pane's dictated field takes them, saying
	// nothing back. True when the words went into a field.
	const request = async (
		session: Session,
		heard: string,
		source: ExecuteOptions['source'],
	): Promise<boolean> => {
		if (session.dictation) {
			return dictate(session, session.dictation, heard, source);
		}

		const target =
			source === 'transcript' && session.isVoiceOn ? defaultDictationOf(session) : null;

		// "Message signals: run the tests" still picks the action with its words, as a request, and so
		// does its label said alone ("input"), which opens the field empty.
		const isOwnRequest =
			target !== null &&
			(dictatedWordsOf(heard) !== '' || isLabelAlone(heard, target.action)) &&
			pickByWords(heard, candidates(session))?.action.id === target.action.id;

		if (
			target &&
			heard.trim() &&
			!isOwnRequest &&
			!clearCommandOf(session, heard, { actionId: target.action.id })
		) {
			const dictation = {
				paneId: target.pane.id,
				actionId: target.action.id,
				field: target.field,
				pieces: [],
			};

			session.dictation = dictation;

			return dictate(session, dictation, heard, source);
		}

		const picked = pickByWords(heard, candidates(session));

		if (!picked) {
			reply(session, heard, "I can't do that here.", 'typed');

			return false;
		}

		reply(session, heard, picked.action.label, 'typed');
		await execute(session, picked.action, picked.paneId, picked.action.args, {
			source,
			dictated: dictatedWordsOf(heard),
		});

		return false;
	};

	const undo = async (session: Session): Promise<Said> => {
		const step = session.history.pop();

		session.pending = null;

		if (!step) {
			push(session);

			return QUIET;
		}

		if (step.isFinal) {
			push(session);

			return { speech: "That change is final: it can't be undone.", call: 'FINAL' };
		}

		session.groups = step.groups;
		session.active = step.active;
		await reloadAll(session);
		push(session);

		return QUIET;
	};

	// What words can mean here: the centre's actions, then the roots.
	const candidates = (session: Session) => [
		...(session.groups[0]?.panes ?? []).flatMap((pane) =>
			pane.result.actions.map((action) => ({ action, paneId: pane.id as string | null })),
		),
		...session.manifest.roots.map((action) => ({
			action: { ...action, placement: 'new' as const },
			paneId: null,
		})),
	];

	const hear = async (session: Session, message: ClientMessage): Promise<void> => {
		received.push(message);

		switch (message.type) {
			case 'hello':
				// The version first: an outdated page gets no welcome, only the close.
				if (switches.isNewer || message.protocolVersion !== PROTOCOL_VERSION) {
					session.socket?.close(CLOSE_CODE.OUTDATED, 'outdated');

					return;
				}

				session.manifest = message.manifest;
				send(session, { type: 'welcome', sessionId: session.id });
				await reloadAll(session);
				push(session);

				return;
			case 'tool_result': {
				const resolve = session.waiting.get(message.requestId);

				session.waiting.delete(message.requestId);
				resolve?.(message.outcome.ok ? message.outcome.result : null);

				return;
			}
			case 'run_suggestion': {
				// Only a chip it offers, for what it was made for.
				const offered = suggestionsOf(screenOf(session)).find(
					(chip) => chip.key === message.key && chip.stamp === message.stamp,
				);

				if (!offered) {
					await clicked(session, message.key, async () => ({
						speech: STALE_CLICK,
						call: 'STALE_ACTION',
					}));

					return;
				}

				if (offered.placement === 'confirm') {
					await hear(session, {
						type: 'confirm',
						answer: offered.key === 'confirm_yes' ? 'yes' : 'no',
						pendingId: offered.stamp ?? '',
					});

					return;
				}

				const root = session.manifest.roots.find((each) => `root.${each.id}` === message.key);
				const [paneId, actionId] = message.key.split('.');
				const pane = session.groups[0]?.panes.find((each) => each.id === paneId);
				const action = root ?? pane?.result.actions.find((each) => each.id === actionId);

				if (action) {
					await clicked(session, offered.label, () =>
						execute(
							session,
							root ? { ...action, placement: 'new' } : action,
							root ? null : (pane?.id ?? null),
							action.args,
						),
					);
				}

				return;
			}
			case 'run_action': {
				const pane = session.groups[0]?.panes.find((each) => each.id === message.paneId);
				const action = pane?.result.actions.find((each) => each.id === message.actionId);

				await clicked(session, message.actionId, async () => {
					if (!pane || !action || pane.resultId !== message.resultId) {
						push(session);

						return { speech: STALE_CLICK, call: 'STALE_ACTION' };
					}

					const given = acceptedArgs(action.params, message.args ?? {});

					// session.ts click: the words a verbatim param needs never come with a click.
					if (isMissingWords(action, given)) {
						return { speech: OWN_WORDS, call: 'MISSING_VALUE' };
					}

					return execute(session, action, pane.id, { ...action.args, ...given });
				});

				return;
			}
			case 'say':
				said.push(message.text);
				await request(session, message.text, 'typed');

				return;
			case 'dictation': {
				if (!session.dictation) {
					return;
				}

				if (message.op === 'send') {
					await clicked(session, 'Send', () => sendDictation(session, 'click'));
				} else if (message.op === 'cancel') {
					await clicked(session, 'Cancel', async () => cancelDictation(session));
				} else {
					session.dictation = { ...session.dictation, pieces: piecesOf(message.text ?? '') };
					push(session);
				}

				return;
			}
			case 'confirm': {
				const pending = session.pending;

				if (!pending || pending.id !== message.pendingId) {
					return;
				}

				await clicked(session, message.answer === 'yes' ? 'Yes' : 'Cancel', async () => {
					if (message.answer === 'yes') {
						return execute(session, pending.action, pending.paneId, pending.args, {
							isConfirmed: true,
						});
					}

					session.pending = null;
					push(session);

					return { speech: "Okay, I won't.", call: 'CANCELLED' };
				});

				return;
			}
			case 'focus':
				await clicked(session, 'go back', async () => {
					const group = session.groups.find((each) => each.id === message.groupId);

					session.pending = null;

					if (group) {
						record(session);
						session.groups = [group, ...session.groups.filter((each) => each !== group)];
						session.active = group.panes[0]?.id ?? null;
					}

					push(session);

					return QUIET;
				});

				return;
			case 'close': {
				const title =
					session.groups.flatMap((group) => group.panes).find((pane) => pane.id === message.paneId)
						?.result.title ?? 'pane';

				await clicked(session, `close ${title}`, async () => {
					session.pending = null;
					record(session);
					session.groups = close(session.groups, message.paneId);
					session.active = activeAfterClose(session.groups);
					push(session);

					return QUIET;
				});

				return;
			}
			case 'undo':
				await clicked(session, 'Undo', () => undo(session));

				return;
			case 'set_active':
				if (session.active !== message.paneId && isInCentre(session.groups, message.paneId)) {
					session.active = message.paneId;
					push(session);
				}

				return;
			case 'open_announced':
				await clicked(session, 'Open it', async () => {
					const target = session.announced.get(message.announcementId);

					session.announced.clear();

					if (!target) {
						return { speech: 'That news has gone.', call: 'STALE_ACTION' };
					}

					await open(session, target.tool, target.args, 'new', null);

					return QUIET;
				});

				return;
			case 'report': {
				for (const reported of message.panes) {
					const pane = session.groups
						.flatMap((group) => group.panes)
						.find((each) => each.id === reported.paneId);

					if (pane && pane.resultId === reported.resultId) {
						pane.result = reported.result;
					}
				}

				push(session);

				return;
			}
			case 'voice':
				session.isVoiceOn = message.on && !switches.voiceFails;

				if (!message.on) {
					send(session, { type: 'voice_status', status: 'off', message: '' });

					return;
				}

				send(session, { type: 'voice_status', status: 'connecting', message: '' });
				send(
					session,
					switches.voiceFails
						? { type: 'voice_status', status: 'error', message: switches.voiceFails }
						: { type: 'voice_status', status: 'on', message: '' },
				);

				return;
			default:
				return;
		}
	};

	const cors = (request: Request): Record<string, string> => ({
		'access-control-allow-origin': request.headers.get('origin') ?? '*',
		'access-control-allow-headers': 'authorization, content-type',
		'access-control-allow-methods': 'GET, POST, OPTIONS',
	});

	const isOriginAllowed = (request: Request): boolean =>
		switches.allowedOrigins === null ||
		switches.allowedOrigins.includes(request.headers.get('origin') ?? '');

	const createSession = async (request: Request): Promise<Response> => {
		createsAsked += 1;
		await Bun.sleep(switches.createDelayMs);

		if (request.headers.get('authorization') !== `Bearer ${token}` || switches.refuse) {
			return Response.json(
				{ code: 'UNAUTHORIZED', message: switches.refuse ?? 'Unknown key.' },
				{ status: 401, headers: cors(request) },
			);
		}

		// admit.ts: a known key used from a page not on its origins is a final no, with its sentence.
		if (!isOriginAllowed(request)) {
			return Response.json(
				{ code: 'FORBIDDEN_ORIGIN', message: ORIGIN_REFUSED },
				{ status: 403, headers: cors(request) },
			);
		}

		// session-registry.ts newSessionId: 128-bit hex.
		const sessionId = randomBytes(16).toString('hex');

		sessions.set(sessionId, {
			id: sessionId,
			socket: null,
			manifest: { tools: [], roots: [] },
			groups: [],
			active: null,
			history: [],
			pending: null,
			waiting: new Map(),
			announced: new Map(),
			dictation: null,
			isVoiceOn: false,
		});

		return Response.json({ sessionId }, { status: 201, headers: cors(request) });
	};

	const server: Server<{ sessionId: string }> = Bun.serve<{ sessionId: string }>({
		hostname: '127.0.0.1',
		port: 0,
		fetch: (request, bunServer) => {
			const [, first, id] = new URL(request.url).pathname.split('/');

			if (request.method === 'OPTIONS') {
				return new Response(null, { status: 204, headers: cors(request) });
			}

			if (first === 'sessions' && !id && request.method === 'POST') {
				return createSession(request);
			}

			if (first === 'sessions' && id) {
				return new Response(null, { status: sessions.has(id) ? 200 : 404, headers: cors(request) });
			}

			// session-server.ts: a socket from an origin not allowed is refused before anything else.
			if (first === 'ws' && !isOriginAllowed(request)) {
				return Response.json({ code: 'FORBIDDEN_ORIGIN' }, { status: 403 });
			}

			if (first === 'ws' && id && sessions.has(id)) {
				return bunServer.upgrade(request, { data: { sessionId: id } })
					? undefined
					: new Response('upgrade failed', { status: 400 });
			}

			return new Response('not found', { status: 404, headers: cors(request) });
		},
		websocket: {
			open: (socket) => {
				const session = sessions.get(socket.data.sessionId);

				if (session) {
					// A second tab takes the session over, as the real server does.
					session.socket?.close(CLOSE_CODE.REPLACED, 'replaced');
					session.socket = socket;
				}
			},
			message: (socket, raw) => {
				const session = sessions.get(socket.data.sessionId);

				if (!session || typeof raw !== 'string') {
					return;
				}

				const value: unknown = JSON.parse(raw);
				const parsed = clientMessageSchema.safeParse(value);

				if (parsed.success) {
					void hear(session, parsed.data);

					return;
				}

				// session-server.ts onText: a tool result the browser could not shape fails its run now,
				// not at its timeout.
				const requestId = brokenResultRequestId(value);

				if (requestId) {
					const resolve = session.waiting.get(requestId);

					session.waiting.delete(requestId);
					resolve?.(null);
				}

				send(session, { type: 'error', code: 'MALFORMED', message: 'frame refused' });
			},
			close: (socket) => {
				const session = sessions.get(socket.data.sessionId);

				if (session?.socket === socket) {
					session.socket = null;
				}
			},
		},
	});

	return {
		url: `http://127.0.0.1:${server.port}`,
		token,
		switches,
		received,
		said,
		createsAsked: () => createsAsked,
		sessionIds: () => [...sessions.keys()],
		announce: (sessionId, news) => {
			const session = sessions.get(sessionId);

			if (!session) {
				return;
			}

			// Only the newest news can be opened.
			session.announced.clear();

			if (news.open) {
				session.announced.set(news.id, news.open);
			}

			send(session, {
				type: 'announce',
				id: news.id,
				text: news.text,
				priority: 'normal',
				openLabel: news.open ? 'Open it' : null,
			});
		},
		sayTurn: (sessionId, heard, text) => {
			const session = sessions.get(sessionId);

			if (session) {
				send(session, {
					type: 'turn',
					turnId: nextId('u'),
					phase: 'idle',
					heard,
					reply: text,
					via: 'transcript',
					call: '',
				});
			}
		},
		hearing: (sessionId, words) => {
			const session = sessions.get(sessionId);

			if (session) {
				send(session, listeningTurn(words));
			}
		},
		hearGrowing: async (sessionId, utterance, gapMs = 60) => {
			const words = utterance.split(/\s+/).filter(Boolean);

			for (let count = 1; count <= words.length; count += 1) {
				const session = sessions.get(sessionId);

				if (!session) {
					return;
				}

				send(session, listeningTurn(words.slice(0, count).join(' ')));
				await Bun.sleep(gapMs);
			}
		},
		thinking: (sessionId, heard) => {
			const session = sessions.get(sessionId);

			if (session) {
				send(session, {
					type: 'turn',
					turnId: 'voice',
					phase: 'thinking',
					heard,
					reply: '',
					via: 'transcript',
					call: '',
				});
			}
		},
		speak: async (sessionId, heard) => {
			const session = sessions.get(sessionId);

			if (session) {
				said.push(heard);

				if (!(await request(session, heard, 'transcript'))) {
					return;
				}

				// Taken into the field: nothing is said back. As the hosted server does, the utterance
				// is thought over, the turn ends, and it is said again as still being heard, which the
				// box must not show as new words.
				send(session, {
					type: 'turn',
					turnId: 'voice',
					phase: 'thinking',
					heard,
					reply: '',
					via: 'transcript',
					call: '',
				});
				send(session, {
					type: 'turn',
					turnId: nextId('u'),
					phase: 'idle',
					heard: '',
					reply: '',
					via: 'transcript',
					call: '',
				});
				send(session, {
					type: 'turn',
					turnId: 'voice',
					phase: 'listening',
					heard,
					reply: '',
					via: 'transcript',
					call: '',
				});
			}
		},
		dictationOf: (sessionId) => sessions.get(sessionId)?.dictation ?? null,
		drop: (sessionId) => sessions.get(sessionId)?.socket?.close(1011, 'dropped'),
		end: (sessionId, reason) => {
			sessions.get(sessionId)?.socket?.close(CLOSE_CODE.ENDED, reason);
			sessions.delete(sessionId);
		},
		reloadAll: async (sessionId) => {
			const session = sessions.get(sessionId);

			if (session) {
				await reloadAll(session);
				push(session);
			}
		},
		stop: () => server.stop(true),
	};
};
