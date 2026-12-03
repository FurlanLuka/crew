import { describe, expect, it } from 'bun:test';
import type { Announce, SessionEvent } from '../announce/announce.js';
import type { Input, Stamped, State } from '../shared/protocol.js';
import { createInitialState } from '../state/reducer.js';
import type { AnnouncePoster, GenuiNews } from './announce-post.js';
import { readTurnNews, startAnnounceFeed, toNews, withSessionName } from './announce-feed.js';

const stampedOf = (input: Input, seq = 7): Stamped => ({ seq, at: 0, id: `i${seq}`, input });

const turnEnded = (ref: string, text: string, turnId?: string): Input => ({
	type: 'turn_ended',
	ref,
	costUsd: 0,
	text,
	...(turnId ? { turnId } : {}),
});

const stateWith = (names: Record<string, string> = {}): State => ({
	...createInitialState(),
	names,
});

describe('readTurnNews', () => {
	it('a turn ended → news named after the session, one id per turn', () =>
		expect(
			readTurnNews(
				stampedOf(turnEnded('store-front/main', 'Done.')),
				stateWith({ 'store-front/main': 'Store' }),
			),
		).toEqual({
			ref: 'store-front/main',
			id: 'turn:store-front/main:i7',
			label: 'Store',
			text: 'Done.',
		}));

	it("a remote turn's id → its own turn id, so a reconnect reports it once", () =>
		expect(
			readTurnNews(stampedOf(turnEnded('vm1:store-front/main', 'Done.', 'tu-1')), stateWith())?.id,
		).toBe('turn:vm1:store-front/main:tu-1'));

	it('a setup session, an empty reply, another input → not news', () => {
		expect(readTurnNews(stampedOf(turnEnded('setup', 'Done.')), stateWith())).toBeNull();
		expect(readTurnNews(stampedOf(turnEnded('store-front/main', '  ')), stateWith())).toBeNull();
		expect(
			readTurnNews(stampedOf({ type: 'turn_started', ref: 'store-front/main' }), stateWith()),
		).toBeNull();
	});
});

describe('withSessionName', () => {
	it('a question → "<name> asks: …"; a report → "<name>: …"', () => {
		expect(withSessionName('store-front', 'asks: push it?')).toBe('store-front asks: push it?');
		expect(withSessionName('store-front', 'Pushed it.')).toBe('store-front: Pushed it.');
	});
});

describe('toNews', () => {
	const turn = { ref: 'store-front/main#2', id: 'turn:x', label: 'Fix the cart', text: '…' };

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
	const run = async (isOn: boolean, line: string | null) => {
		let listener: ((stamped: Stamped, state: State) => void) | null = null;
		const events: SessionEvent[] = [];
		const posted: GenuiNews[] = [];

		const announce: Announce = async (event) => {
			events.push(event);

			return line ? { text: line, priority: 'normal' } : null;
		};

		const poster: AnnouncePoster = {
			setSession: () => undefined,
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
			announce,
			poster,
			isOn: () => isOn,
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

		expect(events.map((event) => event.kind)).toEqual(['turn_ended']);
		expect(posted).toEqual([
			{
				id: 'turn:store-front/main:i7',
				text: 'store-front/main: Store front pushed it.',
				priority: 'normal',
				open: { tool: 'session', args: { ref: 'store-front/main' } },
			},
		]);
	});

	it('nothing worth saying → nothing posted', async () =>
		expect((await run(true, null)).posted).toEqual([]));

	it('a key missing → not even worded', async () => {
		const { events, posted } = await run(false, 'Store front pushed it.');

		expect(events).toEqual([]);
		expect(posted).toEqual([]);
	});
});
