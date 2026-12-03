// A generative-ui session server small enough to read, for the Voice OS tab's UI tests: it speaks the
// protocol of @furlanluka/gen-ui-workspace (every frame it sends is parsed with that package's own
// schema first) and places panes as the real one does — replace, beside in a slot, a new group that
// parks the rest, a group asked for again brought back, undo, confirmations, a redirect once. Words
// are matched to an action by the words they share with its label: no model, no keys.
import {
	type ActionSpec,
	type Args,
	CLOSE_TOOL,
	type ClientMessage,
	clientMessageSchema,
	type Manifest,
	PROTOCOL_VERSION,
	type PaneResult,
	type ServerMessage,
	serverMessageSchema,
	type ToolRunResult,
	type ViewPane,
} from '@furlanluka/gen-ui-workspace/protocol';
import type { Server, ServerWebSocket } from 'bun';

interface Pane {
	id: string;
	tool: string;
	args: Args;
	resultId: string;
	result: PaneResult;
	stale: boolean;
}

interface Group {
	id: string;
	panes: Pane[];
}

interface Pending {
	id: string;
	action: ActionSpec;
	paneId: string | null;
	args: Args;
}

interface Session {
	id: string;
	socket: ServerWebSocket<{ sessionId: string }> | null;
	manifest: Manifest;
	groups: Group[];
	history: { groups: Group[]; undo: { tool: string; args: Args } | null }[];
	pending: Pending | null;
	waiting: Map<string, (result: ToolRunResult | null) => void>;
	voice: boolean;
}

export interface FakeGenui {
	url: string;
	token: string;
	sessions: Map<string, Session>;
	// Every frame the browser sent, by type.
	received: ClientMessage[];
	// What the browser said in words, and the voice switches it sent.
	said: string[];
	// Pushes news the way /announce does once a quiet moment comes.
	announce: (sessionId: string, news: { id: string; text: string; openLabel?: string }) => void;
	// Ends the socket the way a dropped network does: the browser reconnects.
	drop: (sessionId: string) => void;
	stop: () => void;
}

let counter = 0;

const nextId = (prefix: string): string => {
	counter += 1;

	return `${prefix}${counter}`;
};

const toWords = (text: string): Set<string> =>
	new Set(
		text
			.toLowerCase()
			.replace(/[^a-z0-9 ]+/g, ' ')
			.split(' ')
			.filter((word) => word.length > 2 && !['the', 'and', 'for', 'show', 'open'].includes(word)),
	);

// The fake Jev: the action whose label shares the most words with the request.
const pickByWords = (text: string, actions: { action: ActionSpec; paneId: string | null }[]) => {
	const asked = toWords(text);
	let best: { action: ActionSpec; paneId: string | null; score: number } | null = null;

	for (const each of actions) {
		const score = [...toWords(each.action.label)].filter((word) => asked.has(word)).length;

		if (score > 0 && (!best || score > best.score)) {
			best = { ...each, score };
		}
	}

	return best;
};

const groupKeyOf = (tool: string, args: Args): string => `${tool} ${JSON.stringify(args)}`;

export const startFakeGenui = ({
	token = 'test-genui-key',
}: {
	token?: string;
} = {}): FakeGenui => {
	const sessions = new Map<string, Session>();
	const received: ClientMessage[] = [];
	const said: string[] = [];

	const send = (session: Session, message: ServerMessage): void => {
		session.socket?.send(JSON.stringify(serverMessageSchema.parse(message)));
	};

	const kindOf = (session: Session, tool: string) =>
		session.manifest.tools.find((each) => each.name === tool);

	const slotOf = (session: Session, tool: string): string => kindOf(session, tool)?.slot ?? tool;

	const toView = (session: Session) => ({
		groups: session.groups.map((group) => ({
			id: group.id,
			title: group.panes[0]?.result.title ?? '',
			panes: group.panes.map(
				(pane): ViewPane => ({
					id: pane.id,
					tool: pane.tool,
					args: pane.args,
					resultId: pane.resultId,
					title: pane.result.title,
					subtitle: pane.result.subtitle,
					summary: pane.result.summary,
					size: pane.result.size,
					stale: pane.stale,
					confirm:
						session.pending?.paneId === pane.id ? (session.pending.action.confirm ?? null) : null,
					confirmDestructive: Boolean(session.pending?.action.destructive),
				}),
			),
		})),
		active: session.groups[0]?.panes[0]?.id ?? null,
		pendingLabel: session.pending?.action.confirm ?? null,
		pendingId: session.pending?.id ?? null,
		canUndo: session.history.length > 0,
		historyDepth: session.history.length,
		suggestions: [],
	});

	const push = (session: Session): void =>
		send(session, {
			type: 'state',
			view: toView(session),
			retain: session.groups.flatMap((group) => group.panes.map((pane) => pane.resultId)),
			turnId: null,
		});

	const runTool = (session: Session, tool: string, args: Args, resultId = nextId('r')) =>
		new Promise<{ resultId: string; result: ToolRunResult | null }>((resolve) => {
			const requestId = nextId('q');

			session.waiting.set(requestId, (result) => resolve({ resultId, result }));
			send(session, { type: 'run_tool', requestId, turnId: null, resultId, tool, args });
		});

	const snapshot = (session: Session, undo: Session['history'][number]['undo'] = null): void => {
		session.history.push({
			groups: session.groups.map((group) => ({ ...group, panes: [...group.panes] })),
			undo,
		});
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

	const place = (session: Session, pane: Pane, placement: string, from: string | null): void => {
		const group = session.groups.find((each) => each.panes.some((one) => one.id === from));

		if (placement === 'new' || !group) {
			const key = groupKeyOf(pane.tool, pane.args);
			const existing = session.groups.findIndex(
				(each) => each.panes[0] && groupKeyOf(each.panes[0].tool, each.panes[0].args) === key,
			);
			const kept = existing === -1 ? null : session.groups.splice(existing, 1)[0];

			session.groups.unshift(
				kept
					? { ...kept, panes: [pane, ...kept.panes.slice(1)] }
					: { id: nextId('g'), panes: [pane] },
			);

			return;
		}

		if (placement === 'beside') {
			const slot = slotOf(session, pane.tool);
			const others = group.panes.filter(
				(each, index) => index === 0 || slotOf(session, each.tool) !== slot,
			);

			group.panes = [...others, pane].slice(0, 3);

			return;
		}

		group.panes = group.panes.map((each) => (each.id === from ? pane : each));
	};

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

	const close = (session: Session, paneId: string): void => {
		session.groups = session.groups
			.map((group) =>
				group.panes[0]?.id === paneId
					? { ...group, panes: [] }
					: { ...group, panes: group.panes.filter((pane) => pane.id !== paneId) },
			)
			.filter((group) => group.panes.length > 0);
	};

	const toast = (session: Session, text: string, undoable: boolean): void =>
		send(session, {
			type: 'toast',
			id: nextId('t'),
			text,
			undoable,
			historyDepth: session.history.length,
		});

	const reply = (session: Session, heard: string, text: string, via: 'typed' | 'click'): void =>
		send(session, {
			type: 'turn',
			turnId: nextId('u'),
			phase: 'idle',
			heard,
			reply: text,
			via,
			call: '',
		});

	const execute = async (
		session: Session,
		action: ActionSpec,
		paneId: string | null,
		args: Args,
		confirmed = false,
	) => {
		if (action.confirm && !confirmed) {
			session.pending = { id: nextId('c'), action, paneId, args };
			push(session);

			return;
		}

		session.pending = null;

		if (action.tool === CLOSE_TOOL) {
			snapshot(session);

			if (paneId) {
				close(session, paneId);
			}

			push(session);

			return;
		}

		if (kindOf(session, action.tool)?.kind === 'mutation') {
			const { result } = await runTool(session, action.tool, args);

			if (result?.kind !== 'mutation') {
				toast(session, "That didn't work.", false);

				return;
			}

			const outcome = result.result;

			if (outcome.status === 'done') {
				snapshot(session, outcome.undo ?? null);

				if (outcome.open && paneId) {
					const opened = await loadView(session, outcome.open.tool, outcome.open.args);

					if (opened) {
						place(session, opened, 'replace', paneId);
					}
				}

				toast(session, outcome.toast ?? outcome.speech, Boolean(outcome.undo));
			} else {
				const source = session.groups
					.flatMap((group) => group.panes)
					.find((pane) => pane.id === paneId);

				if (source) {
					await reload(session, source);
				}

				toast(session, outcome.speech, false);
			}

			push(session);

			return;
		}

		const pane = await loadView(session, action.tool, args);

		if (!pane) {
			toast(session, "Couldn't open that.", false);

			return;
		}

		snapshot(session);
		place(session, pane, action.placement, paneId);
		push(session);
	};

	const undo = async (session: Session): Promise<void> => {
		const step = session.history.pop();

		if (!step) {
			return;
		}

		if (step.undo) {
			await runTool(session, step.undo.tool, step.undo.args);
		}

		session.groups = step.groups;

		for (const pane of session.groups.flatMap((group) => group.panes)) {
			await reload(session, pane);
		}

		push(session);
	};

	const centreActions = (session: Session) => [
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
				session.manifest = message.manifest;
				send(session, { type: 'welcome', sessionId: session.id });

				if (message.protocolVersion !== PROTOCOL_VERSION) {
					session.socket?.close(4000, 'outdated');

					return;
				}

				for (const pane of session.groups.flatMap((group) => group.panes)) {
					await reload(session, pane);
				}

				push(session);

				return;
			case 'tool_result': {
				const resolve = session.waiting.get(message.requestId);

				session.waiting.delete(message.requestId);
				resolve?.(message.outcome.ok ? message.outcome.result : null);

				return;
			}
			case 'run_suggestion': {
				const root = session.manifest.roots.find((each) => `root.${each.id}` === message.key);

				// As the real server: a root it never offered as a chip is refused.
				if (root?.suggest === false) {
					reply(session, '', 'That changed before your click landed.', 'click');

					return;
				}

				if (root) {
					await execute(session, { ...root, placement: 'new' }, null, root.args);
				}

				return;
			}
			case 'run_action': {
				const pane = session.groups[0]?.panes.find((each) => each.id === message.paneId);
				const action = pane?.result.actions.find((each) => each.id === message.actionId);

				if (!pane || !action || pane.resultId !== message.resultId) {
					reply(session, '', "That's out of date: try again.", 'click');

					return;
				}

				const given = Object.fromEntries(
					Object.entries(message.args ?? {}).filter(([name]) => name in action.params),
				);

				await execute(session, action, pane.id, { ...action.args, ...given });

				return;
			}
			case 'say': {
				said.push(message.text);
				const picked = pickByWords(message.text, centreActions(session));

				if (!picked) {
					reply(session, message.text, "I can't do that here.", 'typed');

					return;
				}

				reply(session, message.text, picked.action.label, 'typed');
				await execute(session, picked.action, picked.paneId, picked.action.args);

				return;
			}
			case 'confirm': {
				const pending = session.pending;

				if (!pending || pending.id !== message.pendingId) {
					return;
				}

				if (message.answer === 'yes') {
					await execute(session, pending.action, pending.paneId, pending.args, true);
				} else {
					session.pending = null;
					push(session);
				}

				return;
			}
			case 'focus': {
				const index = session.groups.findIndex((group) => group.id === message.groupId);
				const [group] = index === -1 ? [] : session.groups.splice(index, 1);

				if (group) {
					snapshot(session);
					session.groups.unshift(group);
				}

				push(session);

				return;
			}
			case 'close':
				snapshot(session);
				close(session, message.paneId);
				push(session);

				return;
			case 'undo':
				await undo(session);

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
				session.voice = message.on;
				send(session, {
					type: 'voice_status',
					status: message.on ? 'connecting' : 'off',
					message: '',
				});

				if (message.on) {
					send(session, { type: 'voice_status', status: 'on', message: '' });
				}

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

	const server: Server<{ sessionId: string }> = Bun.serve<{ sessionId: string }>({
		hostname: '127.0.0.1',
		port: 0,
		fetch: (request, bunServer) => {
			const url = new URL(request.url);
			const [, first, id] = url.pathname.split('/');

			if (request.method === 'OPTIONS') {
				return new Response(null, { status: 204, headers: cors(request) });
			}

			if (first === 'sessions' && !id && request.method === 'POST') {
				if (request.headers.get('authorization') !== `Bearer ${token}`) {
					return Response.json(
						{ code: 'UNAUTHORIZED', message: 'Unknown key.' },
						{ status: 401, headers: cors(request) },
					);
				}

				const sessionId = `s${nextId('')}${'x'.repeat(24)}`;

				sessions.set(sessionId, {
					id: sessionId,
					socket: null,
					manifest: { tools: [], roots: [] },
					groups: [],
					history: [],
					pending: null,
					waiting: new Map(),
					voice: false,
				});

				return Response.json({ sessionId }, { status: 201, headers: cors(request) });
			}

			if (first === 'sessions' && id) {
				return new Response(null, { status: sessions.has(id) ? 200 : 404, headers: cors(request) });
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
					session.socket?.close(4001, 'replaced');
					session.socket = socket;
				}
			},
			message: (socket, raw) => {
				const session = sessions.get(socket.data.sessionId);

				if (!session || typeof raw !== 'string') {
					return;
				}

				const parsed = clientMessageSchema.safeParse(JSON.parse(raw));

				if (parsed.success) {
					void hear(session, parsed.data);
				}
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
		sessions,
		received,
		said,
		announce: (sessionId, news) => {
			const session = sessions.get(sessionId);

			if (session) {
				send(session, {
					type: 'announce',
					id: news.id,
					text: news.text,
					priority: 'normal',
					openLabel: news.openLabel ?? null,
				});
			}
		},
		drop: (sessionId) => sessions.get(sessionId)?.socket?.close(1011, 'dropped'),
		stop: () => server.stop(true),
	};
};
