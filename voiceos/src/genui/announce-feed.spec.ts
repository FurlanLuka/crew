import { describe, expect, it } from 'bun:test';
import type { Announce, SessionEvent } from '../announce/announce.js';
import type { Input, Stamped, State, WorktreeInfo } from '../shared/protocol.js';
import { createInitialState, createSession } from '../state/reducer.js';
import type { AnnouncePoster, GenuiNews } from './announce-post.js';
import { readTurnNews, startAnnounceFeed, toNews, withSessionName } from './announce-feed.js';

const stampedOf = (input: Input, seq = 7): Stamped => ({
	seq,
	at: 0,
	id: `i${seq}`,
	input,
});

const turnEnded = (ref: string, text: string, turnId?: string): Input => ({
	type: 'turn_ended',
	ref,
	costUsd: 0,
	text,
	...(turnId ? { turnId } : {}),
});

const worktree = (ref: string): WorktreeInfo => ({
	ref,
	label: ref,
	branch: '',
	cwd: '/w',
	dirs: [],
	isPinned: false,
});

const REFS = ['store-front/main', 'vm1:store-front/main', 'store-front/main#2', 'setup'];

const stateWith = (names: Record<string, string> = {}): State => ({
	...createInitialState(),
	sessions: Object.fromEntries(REFS.map((ref) => [ref, createSession(worktree(ref))])),
	names,
});

// The state before the turn's end: a send in flight, its words the last request.
const answering = (state: State, ref: string, asked = 'push it'): State => {
	const session = state.sessions[ref];

	return session
		? {
				...state,
				sessions: {
					...state.sessions,
					[ref]: {
						...session,
						currentSendId: 's1',
						requests: [{ text: asked, at: 0 }],
					},
				},
			}
		: state;
};

const read = (
	stamped: Stamped,
	state: State,
	before = answering(state, stamped.input.type === 'turn_ended' ? stamped.input.ref : ''),
) => readTurnNews({ stamped, before, state, boot: 'b1' });

describe('readTurnNews', () => {
	it('a turn that answered a send → news named after the session, one id per turn, what was asked', () =>
		expect(
			read(
				stampedOf(turnEnded('store-front/main', 'Done.')),
				stateWith({ 'store-front/main': 'Store' }),
			),
		).toEqual({
			ref: 'store-front/main',
			id: 'turn:b1:store-front/main:i7',
			label: 'Store',
			text: 'Done.',
			asked: 'push it',
		}));

	it("a remote turn's id → its own turn id, so a reconnect reports it once", () =>
		expect(
			read(stampedOf(turnEnded('vm1:store-front/main', 'Done.', 'tu-1')), stateWith())?.id,
		).toBe('turn:b1:vm1:store-front/main:tu-1'));

	it('a setup session, an empty reply, another input → not news', () => {
		expect(read(stampedOf(turnEnded('setup', 'Done.')), stateWith())).toBeNull();
		expect(read(stampedOf(turnEnded('store-front/main', '  ')), stateWith())).toBeNull();
		expect(
			read(stampedOf({ type: 'turn_started', ref: 'store-front/main' }), stateWith()),
		).toBeNull();
	});

	it('a turn that answered no send (self-started, or cut off) → not news, unless it wrote its own line', () => {
		const state = stateWith();
		const idle = (text: string) =>
			read(stampedOf(turnEnded('store-front/main', text)), state, state);

		expect(idle('The background build finished.')).toBeNull();
		expect(idle('<spoken>The background build finished.</spoken>')).toMatchObject({
			ref: 'store-front/main',
			asked: null,
		});
	});
});

describe('withSessionName', () => {
	it('a question → "<name> asks: …"; a report → "<name>: …"', () => {
		expect(withSessionName('store-front', 'asks: push it?')).toBe('store-front asks: push it?');
		expect(withSessionName('store-front', 'Pushed it.')).toBe('store-front: Pushed it.');
	});
});

describe('toNews', () => {
	const turn = {
		ref: 'store-front/main#2',
		id: 'turn:x',
		label: 'Fix the cart',
		text: '…',
		asked: null,
	};

	it("a task's turn → opens the task view; high → urgent", () =>
		expect(toNews(turn, { text: 'asks: merge?', priority: 'high' })).toEqual({
			id: 'turn:x',
			text: 'Fix the cart asks: merge?',
			priority: 'urgent',
			open: { tool: 'task', args: { ref: 'store-front/main#2' } },
		}));

	it("a session's turn → opens the session view", () =>
		expect(
			toNews({ ...turn, ref: 'store-front/main' }, { text: 'Done', priority: 'low' }).open,
		).toEqual({ tool: 'session', args: { ref: 'store-front/main' } }));
});

describe('startAnnounceFeed', () => {
	const run = async (
		isOn: boolean,
		line: string | null,
		{ isReady = true, rejects = false } = {},
	) => {
		let listener: ((stamped: Stamped, state: State) => void) | null = null;
		const events: SessionEvent[] = [];
		const posted: GenuiNews[] = [];

		const announce: Announce = async (event) => {
			events.push(event);

			if (rejects) {
				throw new Error('the narrator timed out');
			}

			return line ? { text: line, priority: 'normal' } : null;
		};

		const poster: AnnouncePoster = {
			setSession: () => undefined,
			isReady: () => isReady,
			post: async (news) => {
				posted.push(news);

				return { kind: 'sent' };
			},
		};

		startAnnounceFeed({
			subscribe: (next) => {
				listener = next;

				return () => undefined;
			},
			initialState: answering(stateWith(), 'store-front/main'),
			announce,
			poster,
			isOn: () => isOn,
			boot: 'b1',
		});
		(listener as unknown as (stamped: Stamped, state: State) => void)(
			stampedOf(turnEnded('store-front/main', 'Pushed it. Anything else?')),
			stateWith(),
		);
		await Bun.sleep(0);

		return { events, posted };
	};

	it('a turn ended with a line to say → worded, then posted', async () => {
		const { events, posted } = await run(true, 'Store front pushed it.');

		expect(events).toEqual([
			{
				kind: 'turn_ended',
				label: 'store-front/main',
				text: 'Pushed it. Anything else?',
				asked: 'push it',
				isFocused: false,
				isReportPromised: false,
			},
		]);
		expect(posted).toEqual([
			{
				id: 'turn:b1:store-front/main:i7',
				text: 'store-front/main: Store front pushed it.',
				priority: 'normal',
				open: { tool: 'session', args: { ref: 'store-front/main' } },
			},
		]);
	});

	it('nothing worth saying → nothing posted', async () =>
		expect((await run(true, null)).posted).toEqual([]));

	it('nowhere to post (no session id yet, or it is gone) → not worded: no model call spent', async () => {
		const { events, posted } = await run(true, 'Store front pushed it.', {
			isReady: false,
		});

		expect(events).toEqual([]);
		expect(posted).toEqual([]);
	});

	it('the narrator throws or times out → nothing posted, and the feed keeps going', async () => {
		const { events, posted } = await run(true, 'Store front pushed it.', {
			rejects: true,
		});

		expect(events.length).toBe(1);
		expect(posted).toEqual([]);
	});

	it('a key missing → not even worded', async () => {
		const { events, posted } = await run(false, 'Store front pushed it.');

		expect(events).toEqual([]);
		expect(posted).toEqual([]);
	});
});
