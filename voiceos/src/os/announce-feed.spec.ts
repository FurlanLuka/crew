import { describe, expect, it } from 'bun:test';
import type { Announce, SessionEvent } from '../announce/announce.js';
import type { Input, Stamped, State, WorktreeInfo } from '../shared/protocol.js';
import { createInitialState, createSession } from '../state/reducer.js';
import type { Announcement as News } from '../shared/os-protocol.js';
import type { SessionLineNews } from './announcer.js';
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

const REFS = [
	'store-front/main',
	'vm1:store-front/main',
	'store-front/main#2',
	'setup',
	'vm1:setup',
];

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

	it('the Crew session → news like any other', () =>
		expect(read(stampedOf(turnEnded('setup', 'Done.')), stateWith())).toMatchObject({
			ref: 'setup',
			text: 'Done.',
		}));

	it("a remote's setup session, an empty reply, another input → not news", () => {
		expect(read(stampedOf(turnEnded('vm1:setup', 'Done.')), stateWith())).toBeNull();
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

describe('toNews limits', () => {
	it('a long line over several lines → one line, cut to what the tab takes', () => {
		const news = toNews(
			{ ref: 'a/b', id: 'i', label: 'Store', text: '', asked: null },
			{ text: `Done.\n\n${'x'.repeat(400)}`, priority: 'normal' },
		);

		expect(news.text).toStartWith('Store: Done. x');
		expect(news.text).toHaveLength(300);
		expect(news.text).toEndWith('…');
	});
});

describe('startAnnounceFeed', () => {
	const run = async (line: string | null, { canAnnounce = true, rejects = false } = {}) => {
		let listener: ((stamped: Stamped, state: State) => void) | null = null;
		const events: SessionEvent[] = [];
		const posted: News[] = [];

		const announce: Announce = async (event) => {
			events.push(event);

			if (rejects) {
				throw new Error('the narrator timed out');
			}

			return line ? { text: line, priority: 'normal' } : null;
		};

		startAnnounceFeed({
			subscribe: (next) => {
				listener = next;

				return () => undefined;
			},
			initialState: answering(stateWith(), 'store-front/main'),
			announce,
			tab: {
				canAnnounce: () => canAnnounce,
				sayLine: () => false,
				announce: (news) => {
					posted.push(news);

					return true;
				},
			},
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
		const { events, posted } = await run('Store front pushed it.');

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
		expect((await run(null)).posted).toEqual([]));

	it('no tab would see it → not worded: no model call spent', async () => {
		const { events, posted } = await run('Store front pushed it.', {
			canAnnounce: false,
		});

		expect(events).toEqual([]);
		expect(posted).toEqual([]);
	});

	it('the narrator throws or times out → nothing posted, and the feed keeps going', async () => {
		const { events, posted } = await run('Store front pushed it.', {
			rejects: true,
		});

		expect(events.length).toBe(1);
		expect(posted).toEqual([]);
	});
});

describe('startAnnounceFeed: the session being talked with', () => {
	const REF = 'store-front/main';

	const feed = (isTalking = true) => {
		const talk = { isTalking };
		const said: SessionLineNews[] = [];
		const posted: News[] = [];
		let listener: (stamped: Stamped, state: State) => void = () => undefined;
		let seq = 0;

		startAnnounceFeed({
			subscribe: (next) => {
				listener = next;

				return () => undefined;
			},
			initialState: answering(stateWith(), REF),
			announce: async () => ({ text: 'worded', priority: 'high' }),
			tab: {
				canAnnounce: () => true,
				announce: (news) => {
					posted.push(news);

					return true;
				},
				sayLine: (news) => {
					if (talk.isTalking) {
						said.push(news);
					}

					return talk.isTalking;
				},
			},
			boot: 'b1',
		});

		const send = async (input: Input, draft = '') => {
			const state = answering(stateWith(), REF);
			const session = state.sessions[REF];

			seq += 1;
			listener(stampedOf(input, seq), {
				...state,
				sessions: { ...state.sessions, ...(session ? { [REF]: { ...session, draft } } : {}) },
			});
			await Bun.sleep(0);
		};

		return {
			talk,
			said,
			posted,
			draft: (draft: string) => send({ type: 'text_delta', ref: REF, text: '' }, draft),
			message: (text: string) => send({ type: 'assistant_text', ref: REF, text }),
			end: (text: string, turnId?: string) => send(turnEnded(REF, text, turnId)),
		};
	};

	it('a line said once its tag closes → not repeated by the rest, the message or the turn’s end', async () => {
		const { said, posted, draft, message, end } = feed();
		const text = '<spoken>Checking the logs.</spoken>\n\nMore.';

		await draft('<spoken>Checking the lo');
		expect(said).toEqual([]);
		await draft('<spoken>Checking the logs.</spoken>');
		await draft(text);
		await message(text);
		await end(text);

		expect(said.map((news) => news.line?.text)).toEqual(['Checking the logs.']);
		expect(posted).toEqual([]);
	});

	it('said in full, however long; its toast is named and cut', async () => {
		const long = `Done. ${'It works now. '.repeat(40)}Push it?`;
		const { said, end } = feed();

		await end(`<spoken>${long}</spoken>`);

		expect(said[0]?.line?.text).toBe(long);
		expect(said[0]?.text).toStartWith(`${REF}: Done.`);
		expect(said[0]?.text).toEndWith('…');
		expect(said[0]?.text.length).toBeLessThanOrEqual(300);
		expect(said[0]).toMatchObject({
			priority: 'normal',
			open: { tool: 'session', args: { ref: REF } },
		});
	});

	it('several messages in a turn → each said, as lines of one turn; the next turn is another', async () => {
		const { said, message, end } = feed();

		await message('<spoken>Checking.</spoken>');
		await message('<spoken>Fixed.</spoken>');
		await end('<spoken>Fixed.</spoken>');
		await message('<spoken>Fixed.</spoken>');

		expect(said.map((news) => news.line?.text)).toEqual(['Checking.', 'Fixed.', 'Fixed.']);
		const turns = said.map((news) => news.line?.turn);
		expect(turns[0]).toBe(turns[1]);
		expect(turns[2]).not.toBe(turns[1]);
		expect(new Set(said.map((news) => news.id)).size).toBe(3);
	});

	it('nobody is talking with it → news at the end, as ever', async () => {
		const { said, posted, message, end } = feed(false);

		await message('<spoken>Fixed.</spoken>');
		await end('<spoken>Fixed.</spoken>');

		expect(said).toEqual([]);
		expect(posted).toHaveLength(1);
	});

	it('voice comes on mid-turn → the closing line is said', async () => {
		const { talk, said, posted, message, end } = feed(false);

		await message('<spoken>Fixed.</spoken>');
		talk.isTalking = true;
		await end('<spoken>Fixed.</spoken>');

		expect(said).toHaveLength(1);
		expect(posted).toEqual([]);
	});

	it('a remote reports the same end twice → said once', async () => {
		const { said, posted, end } = feed();

		await end('<spoken>Fixed.</spoken>', 'tu-1');
		await end('<spoken>Fixed.</spoken>', 'tu-1');

		expect(said).toHaveLength(1);
		expect(posted).toEqual([]);
	});

	it('a last message without a line → worded as news', async () => {
		const { said, posted, end } = feed();

		await end('Pushed it.');

		expect(said).toEqual([]);
		expect(posted).toHaveLength(1);
	});
});
