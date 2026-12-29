import { describe, expect, it } from 'bun:test';
import { CLOSE_CODE, type Announcement } from '../shared/os-protocol.js';
import { MAX_WAIT_MS, type SessionLineNews } from './announcer.js';
import { createLiveSession } from './live-session.js';
import {
	LOOK_KEPT_MS,
	SESSION_IDLE_MS,
	type SessionOwner,
	SessionRegistry,
	VOICE_GRACE_MS,
} from './registry.js';
import {
	fakeClock,
	fakeJev,
	fakeOmnio,
	fakeSocket,
	manifestOf,
	quietHaiku,
	tick,
	until,
} from './test-support.js';

const MAIN = { phoneId: null, origin: 'http://localhost:4000' };
const PHONE = { phoneId: 'p1', origin: 'https://mac.tail.ts.net' };
const NEWS: Announcement = { id: 'n1', text: 'Store: done.', priority: 'normal' };

const LINE: SessionLineNews = {
	...NEWS,
	open: { tool: 'session', args: { ref: 'store-front/main' } },
	line: { turn: 't', text: 'Fixed.', isAsking: false },
};

const setup = ({ maxSessions = 3 } = {}) => {
	const clock = fakeClock();
	const omnio = fakeOmnio();
	const registry = new SessionRegistry({
		maxSessions,
		clock,
		create: (id) =>
			createLiveSession(id, {
				jev: fakeJev('none'),
				haiku: quietHaiku,
				readSonioxKey: () => 'key',
				canTalk: () => true,
				transport: omnio.transport,
				clock,
			}),
	});

	const open = (owner: SessionOwner = MAIN) => {
		const id = registry.open(owner);

		if (!id) {
			throw new Error('no session opened');
		}

		return id;
	};

	const connect = (id: string) => {
		const socket = fakeSocket();

		registry.connect(id, socket);

		return socket;
	};

	const voiceOn = async (id: string, socket: ReturnType<typeof fakeSocket>) => {
		const started = registry.current(id, socket)?.relay.start();

		await until(() => omnio.sockets.length > 0);
		omnio.latest().open();
		await started;
	};

	const hello = async (id: string, socket: ReturnType<typeof fakeSocket>) => {
		const live = registry.current(id, socket);

		await live?.session.perform({ type: 'hello', manifest: manifestOf({}, []) });
		await live?.announcer.pump();
	};

	return { registry, clock, omnio, open, connect, voiceOn, hello };
};

const announced = (socket: ReturnType<typeof fakeSocket>) =>
	socket.sent.filter((m) => m.type === 'announce').map((m) => m.id);

describe('SessionRegistry', () => {
	it('opened → a 128-bit id of its own, known to whoever made it and nobody else', () => {
		const { registry, open } = setup();
		const id = open();

		expect(id).toMatch(/^[0-9a-f]{32}$/);
		expect(open()).not.toBe(id);
		expect(registry.isOwned(id, null)).toBe(true);
		expect(registry.isOwned(id, 'p1')).toBe(false);
		expect(registry.isOwned('nope', null)).toBe(false);
	});

	it.each([
		['its own browser → may connect', MAIN, true],
		['another origin → may not', { ...MAIN, origin: 'https://evil.example' }, false],
		['a phone → may not', { ...MAIN, phoneId: 'p1' }, false],
	])('%s', (_name, caller, allowed) => {
		const { registry, open } = setup();

		expect(registry.mayConnect(open(), caller)).toBe(allowed);
	});

	it('a page on its screen → known by its phone, until it says otherwise, leaves or falls silent', () => {
		const { registry, clock, open, connect } = setup();
		const id = open(PHONE);
		const socket = connect(id);

		expect(registry.lastOnScreen()).toBeNull();
		registry.onScreen(id, true);

		const at = clock.now();

		expect(registry.lastOnScreen('p1')).toBe(at);
		expect(registry.lastOnScreen()).toBe(at);
		expect(registry.lastOnScreen('p2')).toBeNull();

		clock.advance(LOOK_KEPT_MS - 1);
		expect(registry.lastOnScreen('p1')).toBe(at);
		clock.advance(1);
		expect(registry.lastOnScreen('p1')).toBeNull();

		registry.onScreen(id, true);
		registry.onScreen(id, false);
		expect(registry.lastOnScreen('p1')).toBeNull();

		registry.onScreen(id, true);
		registry.disconnect(id, socket);
		expect(registry.lastOnScreen('p1')).toBeNull();
	});

	it('two pages of a phone, one hidden → still on its screen', () => {
		const { registry, open, connect } = setup();
		const shown = open(PHONE);
		const hidden = open(PHONE);

		connect(shown);
		connect(hidden);
		registry.onScreen(shown, true);
		registry.onScreen(hidden, false);

		expect(registry.lastOnScreen('p1')).not.toBeNull();
	});

	it('a second tab → takes over; the first is told and speaks for nobody', () => {
		const { registry, open, connect } = setup();
		const id = open();
		const first = connect(id);
		const second = connect(id);

		registry.disconnect(id, first);

		expect(first.closed).toEqual([
			{ code: CLOSE_CODE.REPLACED, reason: 'replaced by a newer connection' },
		]);
		expect(registry.current(id, first)).toBeNull();
		expect(registry.current(id, second)).not.toBeNull();
	});

	it('the browser goes, voice on → the line hangs up once the grace passes', async () => {
		const { registry, clock, omnio, open, connect, voiceOn } = setup();
		const id = open();
		const socket = connect(id);
		await voiceOn(id, socket);

		registry.disconnect(id, socket);
		clock.advance(VOICE_GRACE_MS - 1);
		const during = omnio.latest().isClosed;
		clock.advance(1);

		expect(during).toBe(false);
		expect(omnio.latest().isClosed).toBe(true);
	});

	it('back within the grace → voice goes on', async () => {
		const { registry, clock, omnio, open, connect, voiceOn } = setup();
		const id = open();
		const socket = connect(id);
		await voiceOn(id, socket);

		registry.disconnect(id, socket);
		clock.advance(VOICE_GRACE_MS - 1);
		connect(id);
		clock.advance(VOICE_GRACE_MS);

		expect(omnio.latest().isClosed).toBe(false);
	});

	it('the browser goes while voice is still connecting → no line is left open', async () => {
		const { registry, clock, omnio, open, connect } = setup();
		const id = open();
		const socket = connect(id);
		let release: () => void = () => undefined;

		omnio.holdCreates(
			new Promise<void>((resolve) => {
				release = resolve;
			}),
		);
		const started = registry.current(id, socket)?.relay.start();

		registry.disconnect(id, socket);
		clock.advance(VOICE_GRACE_MS);
		release();
		await started?.catch(() => undefined);

		expect(omnio.sockets.every((line) => line.isClosed)).toBe(true);
	});

	it('nobody connected for the idle time → forgotten, never before', () => {
		const { registry, clock, open, connect } = setup();
		const id = open();
		const kept = open();
		connect(kept);

		clock.advance(SESSION_IDLE_MS - 1);
		const during = registry.isOwned(id, null);
		clock.advance(1);

		expect(during).toBe(true);
		expect(registry.isOwned(id, null)).toBe(false);
		expect(registry.isOwned(kept, null)).toBe(true);
	});

	it('full → the one left longest ago makes room; every tab still open → no new one', () => {
		const { registry, clock, open, connect } = setup({ maxSessions: 2 });
		const oldest = open();
		clock.advance(1);
		const newer = open();
		const third = open();

		expect(registry.isOwned(oldest, null)).toBe(false);

		connect(newer);
		connect(third);

		expect(registry.open(MAIN)).toBeNull();
	});

	it('a phone removed → its session ends at once with its voice, the others stay', async () => {
		const { registry, omnio, open, connect, voiceOn } = setup();
		const mine = open();
		const phones = open(PHONE);
		const socket = connect(phones);
		await voiceOn(phones, socket);

		registry.endRevoked(() => false);

		expect(socket.closed.map((c) => c.code)).toEqual([CLOSE_CODE.ENDED]);
		expect(omnio.latest().isClosed).toBe(true);
		expect(registry.isOwned(phones, 'p1')).toBe(false);
		expect(registry.isOwned(mine, null)).toBe(true);
	});

	it('news → to the tab looked at last, and only there', async () => {
		const { registry, open, connect, hello } = setup();
		const [a, b] = [open(), open()];
		const [socketA, socketB] = [connect(a), connect(b)];
		await hello(a, socketA);
		await hello(b, socketB);

		registry.looked(a);
		registry.announce(NEWS);
		await tick();

		expect(announced(socketA)).toEqual(['n1']);
		expect(announced(socketB)).toEqual([]);
	});

	it('a session’s own line → only to the tab with voice on and its card in play', async () => {
		const { registry, open, connect, voiceOn } = setup();
		const [a, b] = [open(), open()];
		const [socketA, socketB] = [connect(a), connect(b)];

		const show = (id: string, socket: ReturnType<typeof fakeSocket>, isShown: boolean) => {
			const live = registry.current(id, socket);

			if (live) {
				live.session.isShowing = () => isShown;
			}
		};

		show(a, socketA, true);
		show(b, socketB, true);
		registry.looked(b);

		expect(registry.sayLine(LINE)).toBe(false);
		await voiceOn(a, socketA);
		show(a, socketA, false);
		expect(registry.sayLine(LINE)).toBe(false);
		show(a, socketA, true);
		registry.current(a, socketA)?.session.setPaused(true);
		expect(registry.sayLine(LINE)).toBe(false);
		registry.current(a, socketA)?.session.setPaused(false);

		expect(registry.sayLine(LINE)).toBe(true);
		expect(registry.current(a, socketA)?.announcer.waiting).toBe(1);
		expect(registry.current(b, socketB)?.announcer.waiting).toBe(0);
	});

	it('two tabs talking with it → the line goes to the one looked at last', async () => {
		const { registry, open, connect, voiceOn } = setup();
		const [a, b] = [open(), open()];
		const [socketA, socketB] = [connect(a), connect(b)];

		for (const [id, socket] of [
			[a, socketA],
			[b, socketB],
		] as const) {
			const live = registry.current(id, socket);

			if (live) {
				live.session.isShowing = () => true;
			}

			await voiceOn(id, socket);
		}

		registry.looked(a);

		expect(registry.sayLine(LINE)).toBe(true);
		expect(registry.current(a, socketA)?.announcer.waiting).toBe(1);
		expect(registry.current(b, socketB)?.announcer.waiting).toBe(0);
	});

	it('its tab dropped, voice still in its grace → not said to nobody', async () => {
		const { registry, open, connect, voiceOn } = setup();
		const id = open();
		const socket = connect(id);
		const live = registry.current(id, socket);
		await voiceOn(id, socket);

		if (live) {
			live.session.isShowing = () => true;
		}

		registry.disconnect(id, socket);

		expect(live?.relay.isOn).toBe(true);
		expect(registry.sayLine(LINE)).toBe(false);
	});

	it('a tab that reconnects in the background → the news stays with the one looked at', async () => {
		const { registry, open, connect, hello } = setup();
		const [a, b] = [open(), open()];
		const socketA = connect(a);
		registry.looked(a);
		await hello(a, socketA);

		const socketB = connect(b);
		await hello(b, socketB);
		registry.announce(NEWS);
		await tick();

		expect(announced(socketA)).toEqual(['n1']);
		expect(announced(socketB)).toEqual([]);
	});

	it('a tab connected and never looked at → still gets the news, when it is the only one', async () => {
		const { registry, open, connect, hello } = setup();
		const id = open();
		const socket = connect(id);
		await hello(id, socket);

		registry.announce(NEWS);
		await tick();

		expect(announced(socket)).toEqual(['n1']);
	});

	it('nobody ever connected → no news: nothing is worded for it', () => {
		const { registry, open } = setup();
		open();

		expect(registry.canAnnounce).toBe(false);
		expect(registry.announce(NEWS)).toBe(false);
	});

	it('the tab closed a moment ago → held and shown when it is back; past the wait → not news', async () => {
		const { registry, clock, open, connect, hello } = setup();
		const id = open();
		const socket = connect(id);
		registry.looked(id);
		registry.disconnect(id, socket);

		registry.announce(NEWS);
		const back = connect(id);
		await hello(id, back);

		expect(announced(back)).toEqual(['n1']);

		registry.disconnect(id, back);
		clock.advance(MAX_WAIT_MS);

		expect(registry.canAnnounce).toBe(false);
	});

	it('stopped → every session ends and every line has hung up', async () => {
		const { registry, omnio, open, connect, voiceOn } = setup();
		const id = open();
		await voiceOn(id, connect(id));

		await registry.stop();

		expect(registry.size).toBe(0);
		expect(omnio.latest().isClosed).toBe(true);
		expect(registry.open(MAIN)).toBeNull();
	});
});
