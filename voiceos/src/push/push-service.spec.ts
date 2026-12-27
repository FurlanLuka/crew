import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { permissionAsk, worktree } from '../../test/support/reduce.js';
import { configureLog } from '../log.js';
import { fakeClock, tick } from '../os/test-support.js';
import type { Input } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import { Store } from '../state/store.js';
import { createPush } from './push-service.js';
import { fakePhone, fakePushService } from './test-support.js';

configureLog({ quiet: true });

const FRONT = 'store-front/main';
const CHECKOUT = 'checkout-api/main';
const REMOTE = 'vm1:signals/main';
const ORIGIN = 'https://mac.tail.ts.net';
const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const task = (patch: Partial<TaskInfo> = {}): TaskInfo => ({
	n: 1,
	id: 'abc123',
	title: 'Tidy up',
	status: 'working',
	budget: { spent: 0 },
	rounds: { count: 1 },
	created: '2026-12-01T10:00:00Z',
	updated: '2026-12-01T10:00:00Z',
	...patch,
});

const listed = (tasks: TaskInfo[] = []): Input => ({
	type: 'worktrees',
	worktrees: [{ ...worktree(FRONT), tasks }, worktree(CHECKOUT)],
});

const setup = ({ file = '', phones = ['p1'] } = {}) => {
	if (!file) {
		const dir = mkdtempSync(join(tmpdir(), 'crew-push-'));

		dirs.push(dir);
		file = join(dir, 'push.json');
	}

	const clock = fakeClock();
	const store = new Store(clock.now);
	const service = fakePushService();
	const looks = new Map<string, number>();
	const revoked = new Set<string>();
	const isListReadable = { value: true };
	const browsers = new Map(phones.map((id) => [id, fakePhone(`https://web.push.apple.com/${id}`)]));

	for (const input of [
		listed(),
		{ type: 'activate', ref: FRONT },
		{ type: 'session_started', ref: FRONT },
		{ type: 'activate', ref: CHECKOUT },
		{ type: 'session_started', ref: CHECKOUT },
	] satisfies Input[]) {
		store.dispatch(input);
	}

	const push = createPush({
		file,
		subscribe: (listener) => store.subscribe(listener),
		readState: () => store.state,
		lastLook: (phoneId) => {
			const times = phoneId ? [looks.get(phoneId)] : [...looks.values()];
			const known = times.filter((at) => at !== undefined);

			return known.length > 0 ? Math.max(...known) : null;
		},
		hasPhone: (id) => isListReadable.value && !revoked.has(id),
		isRevoked: (id) => isListReadable.value && revoked.has(id),
		fetch: service.fetch,
		clock,
	});

	for (const [id, { target }] of browsers) {
		if (!push.read(id)) {
			push.subscribe(id, { ...target, origin: ORIGIN });
		}
	}

	// A second at a time: each look may send, and what the service answered lands before the next.
	const pass = async (seconds: number) => {
		for (let second = 0; second < seconds; second += 1) {
			clock.advance(1000);
			await tick();
		}
	};

	const read = async (index = -1) => {
		const sent = service.sent.at(index);
		const phone = [...browsers.values()].find(({ target }) => target.endpoint === sent?.endpoint);

		return sent && phone
			? (JSON.parse(await phone.read(sent.body)) as { notification: Record<string, string> })
					.notification
			: null;
	};

	const ask = (id: string, ref = FRONT) =>
		store.dispatch({ type: 'ask_opened', ask: permissionAsk(id, ref) });
	const answer = (id: string) => store.dispatch({ type: 'ask_closed', askId: id });

	const endTurn = (ref: string, text: string) => {
		store.dispatch({ type: 'send', ref, text: 'go on' });
		store.dispatch({ type: 'turn_started', ref });
		store.dispatch({ type: 'turn_ended', ref, costUsd: 0, text });
	};

	return {
		file,
		clock,
		store,
		service,
		looks,
		revoked,
		isListReadable,
		push,
		pass,
		read,
		ask,
		answer,
		endTurn,
	};
};

describe('a session that needs the developer', () => {
	it('→ the phone rings once, a few seconds on, with who and what kind, never the command', async () => {
		const { ask, pass, service, read } = setup();

		ask('a1');
		await pass(4);
		expect(service.sent).toHaveLength(0);

		await pass(3);
		expect(service.sent).toHaveLength(1);
		expect(await read()).toEqual({
			title: 'store-front/main needs you',
			body: 'It asks for permission.',
			navigate: `${ORIGIN}/chat/session/store-front/main`,
			tag: FRONT,
		});
		expect(service.sent[0]?.headers.get('urgency')).toBe('high');

		await pass(120);
		expect(service.sent).toHaveLength(1);
	});

	it('answered before then → silent; the next one rings', async () => {
		const { ask, answer, pass, service } = setup();

		ask('a1');
		await pass(3);
		answer('a1');
		await pass(20);
		expect(service.sent).toHaveLength(0);

		ask('a2');
		await pass(7);
		expect(service.sent).toHaveLength(1);
	});

	it('an ask opened long ago on another machine → still waits a moment from when crew heard of it', async () => {
		const { store, pass, service } = setup();

		store.dispatch({ type: 'ask_opened', ask: { ...permissionAsk('a1', FRONT), at: 1 } });
		await pass(4);
		expect(service.sent).toHaveLength(0);
		await pass(3);
		expect(service.sent).toHaveLength(1);
	});

	it('two sessions together → one notification for both', async () => {
		const { ask, pass, service, read } = setup();

		ask('a1');
		ask('a2', CHECKOUT);
		await pass(10);

		expect(service.sent).toHaveLength(1);
		expect(await read()).toMatchObject({
			title: '2 sessions need you',
			navigate: `${ORIGIN}/chat/home`,
		});
	});

	it('a reply that ends by asking → rings', async () => {
		const { endTurn, pass, read } = setup();

		endTurn(FRONT, 'Should I push it?');
		await pass(7);

		expect(await read()).toMatchObject({ body: 'It stopped to ask you something.' });
	});

	it('a session that streams all along → looked at once a second, not at every word', async () => {
		const { store, ask, pass, service } = setup();

		ask('a1', CHECKOUT);
		store.dispatch({ type: 'send', ref: FRONT, text: 'go' });

		for (let word = 0; word < 40; word += 1) {
			store.dispatch({ type: 'text_delta', ref: FRONT, text: 'word ' });
			await pass(1);
		}

		expect(service.sent).toHaveLength(1);
	});
});

describe('a task', () => {
	it('needs you, then edited and released → rings once; working and stuck again → once more', async () => {
		const { store, pass, service, read } = setup();

		store.dispatch(listed([task({ status: 'needs_you' })]));
		await pass(7);
		expect(service.sent).toHaveLength(1);
		expect(await read()).toMatchObject({ title: 'store-front/main#1 needs you' });

		store.dispatch(listed([task({ status: 'needs_you', updated: '2026-12-01T11:00:00Z' })]));
		await pass(20);
		expect(service.sent).toHaveLength(1);

		store.dispatch(listed([task({ status: 'working' })]));
		await pass(3);
		store.dispatch(listed([task({ status: 'needs_you' })]));
		await pass(7);
		expect(service.sent).toHaveLength(2);
	});
});

describe('crew on a screen', () => {
	it("on the computer's → the phone waits a minute, and rings if it is still open", async () => {
		const { ask, pass, looks, service, clock } = setup();
		const look = () => looks.set('computer', clock.now());

		look();
		ask('a1');
		await pass(55);
		look();
		expect(service.sent).toHaveLength(0);
		await pass(7);
		expect(service.sent).toHaveLength(1);
	});

	it('on the phone, and still there after → silent', async () => {
		const { ask, pass, looks, service, clock } = setup();

		looks.set('p1', clock.now());
		ask('a1');
		await pass(20);
		looks.set('p1', clock.now());
		await pass(60);
		looks.delete('p1');
		await pass(60);

		expect(service.sent).toHaveLength(0);
	});

	it('on the phone, locked with no last word → rings once it is counted as gone', async () => {
		const { ask, pass, looks, service, clock } = setup();

		looks.set('p1', clock.now());
		await pass(2);
		ask('a1');
		await pass(40);
		expect(service.sent).toHaveLength(0);

		looks.delete('p1');
		await pass(2);
		expect(service.sent).toHaveLength(1);
	});
});

describe('a finished turn', () => {
	it('→ only for a phone that asked for it', async () => {
		const { push, endTurn, pass, service, read } = setup({ phones: ['p1', 'p2'] });

		endTurn(FRONT, 'Done.');
		await pass(10);
		expect(service.sent).toHaveLength(0);

		push.setWantsFinished('p2', true);
		endTurn(FRONT, 'Done.');
		await pass(10);
		expect(service.sent.map(({ endpoint }) => endpoint)).toEqual(['https://web.push.apple.com/p2']);
		expect(await read()).toMatchObject({ title: 'store-front/main finished' });
		expect(service.sent[0]?.headers.get('urgency')).toBe('normal');
	});

	it('at work again within the moment, or crew on a screen → silent', async () => {
		const { push, endTurn, store, looks, clock, pass, service } = setup();

		push.setWantsFinished('p1', true);
		endTurn(FRONT, 'Done.');
		store.dispatch({ type: 'send', ref: FRONT, text: 'and the tests' });
		await pass(20);
		looks.set('computer', clock.now());
		endTurn(CHECKOUT, 'Done.');
		await pass(20);
		looks.delete('computer');
		await pass(20);
		expect(service.sent).toHaveLength(0);

		endTurn(CHECKOUT, 'Done.');
		await pass(10);
		expect(service.sent).toHaveLength(1);
	});

	it('that asks → told as a need, once', async () => {
		const { push, endTurn, pass, service, read } = setup();

		push.setWantsFinished('p1', true);
		endTurn(FRONT, 'Should I push it?');
		await pass(30);

		expect(service.sent).toHaveLength(1);
		expect(await read()).toMatchObject({ title: 'store-front/main needs you' });
	});
});

describe('the push service', () => {
	it('busy, then offline → tried again, and told once', async () => {
		const { ask, pass, service, push } = setup();

		service.answers.push(503, 'offline');
		ask('a1');
		await pass(8);
		expect(service.sent).toHaveLength(1);
		await pass(5);
		expect(service.sent).toHaveLength(2);
		await pass(35);
		expect(service.sent).toHaveLength(3);
		await pass(200);
		expect(service.sent).toHaveLength(3);
		expect(push.read('p1')?.hasFailed).toBe(false);
	});

	it('answered while it is tried again → not sent any more', async () => {
		const { ask, answer, pass, service } = setup();

		service.answers.push(503);
		ask('a1');
		await pass(8);
		answer('a1');
		await pass(60);

		expect(service.sent).toHaveLength(1);
	});

	it('never through → given up, said on the phone; the next one still goes', async () => {
		const { ask, answer, pass, service, push } = setup();

		service.answers.push(500, 500, 500, 500);
		ask('a1');
		await pass(300);
		expect(service.sent).toHaveLength(4);
		expect(push.read('p1')?.hasFailed).toBe(true);

		answer('a1');
		ask('a2');
		await pass(10);
		expect(service.sent).toHaveLength(5);
		expect(push.read('p1')?.hasFailed).toBe(false);
	});

	it('the subscription is gone → forgotten; the other phone still rings', async () => {
		const { ask, pass, service, push } = setup({ phones: ['p1', 'p2'] });

		service.answers.push(410);
		ask('a1');
		await pass(10);

		expect(service.sent).toHaveLength(2);
		expect(push.listPhones()).toEqual(['p2']);
	});
});

describe('a phone', () => {
	it('that turned them on while something waits → rings for what comes next, not for that', async () => {
		const { ask, pass, service, push, store } = setup({ phones: [] });

		ask('a1');
		await pass(20);
		push.subscribe('p1', { ...fakePhone().target, origin: ORIGIN });
		await pass(20);
		expect(service.sent).toHaveLength(0);

		store.dispatch({ type: 'ask_opened', ask: permissionAsk('a2', CHECKOUT) });
		await pass(10);
		expect(service.sent).toHaveLength(1);
	});

	it('that turned them on just after something came up, crew on its screen → not for that either', async () => {
		const { ask, pass, service, push, looks, clock, store } = setup({ phones: [] });

		looks.set('p1', clock.now());
		ask('a1');
		await pass(20);
		ask('a3', CHECKOUT);
		push.subscribe('p1', { ...fakePhone().target, origin: ORIGIN });
		looks.clear();
		await pass(90);
		expect(service.sent).toHaveLength(0);

		store.dispatch({ type: 'ask_closed', askId: 'a3' });
		store.dispatch({ type: 'ask_opened', ask: permissionAsk('a2', CHECKOUT) });
		await pass(10);
		expect(service.sent).toHaveLength(1);
	});

	it('removed from crew → nothing more, and forgotten; the list unreadable → kept, and told later', async () => {
		const { ask, answer, pass, service, push, revoked, isListReadable } = setup();

		isListReadable.value = false;
		ask('a1');
		push.endRevoked();
		await pass(20);
		expect(service.sent).toHaveLength(0);
		expect(push.listPhones()).toEqual(['p1']);

		isListReadable.value = true;
		await pass(3);
		expect(service.sent).toHaveLength(1);

		revoked.add('p1');
		answer('a1');
		ask('a2');
		await pass(20);
		expect(service.sent).toHaveLength(1);
		push.endRevoked();
		expect(push.listPhones()).toEqual([]);
	});

	it('its test → sent at once', async () => {
		const { push, read, service } = setup();

		expect(await push.sendTest('p1')).toBe('sent');
		expect(await read()).toMatchObject({ title: 'Notifications work' });
		expect(await push.sendTest('p2')).toBeNull();
		expect(service.sent).toHaveLength(1);
	});

	it('an endpoint or keys that are no push subscription → refused, nothing kept', () => {
		const { push } = setup({ phones: [] });
		const { target } = fakePhone();

		expect(
			push.subscribe('p1', { ...target, endpoint: 'https://evil.example/x', origin: ORIGIN }),
		).toBe('BAD_ENDPOINT');
		expect(push.subscribe('p1', { ...target, p256dh: 'AAAA', origin: ORIGIN })).toBe('BAD_KEYS');
		expect(push.listPhones()).toEqual([]);
	});

	it('subscribed again on opening → keeps its choice', () => {
		const { push } = setup();

		push.setWantsFinished('p1', true);
		push.subscribe('p1', { ...fakePhone().target, origin: ORIGIN });

		expect(push.read('p1')?.wantsFinished).toBe(true);
	});
});

describe('crew restarted', () => {
	it('what was told → not told again; what came up while it was down → told', async () => {
		const first = setup();

		first.store.dispatch(listed([task({ status: 'needs_you' })]));
		await first.pass(10);
		expect(first.service.sent).toHaveLength(1);
		first.push.stop();

		const second = setup({ file: first.file });

		second.store.dispatch(listed([task({ status: 'needs_you' })]));
		await second.pass(20);
		expect(second.service.sent).toHaveLength(0);
		second.push.stop();

		const third = setup({ file: first.file });

		third.store.dispatch(
			listed([task({ status: 'needs_you' }), task({ n: 2, status: 'needs_you' })]),
		);
		await third.pass(20);
		expect(third.service.sent).toHaveLength(1);
	});

	it("another machine's ask, told before → not told again when its link is back", async () => {
		const connect = ({ store }: ReturnType<typeof setup>) => {
			store.dispatch({ type: 'machines', machines: [VM1] });
			store.dispatch({
				type: 'worktrees',
				worktrees: [worktree(FRONT), worktree(CHECKOUT), worktree(REMOTE)],
			});
			store.dispatch({ type: 'activate', ref: REMOTE });
			store.dispatch({
				type: 'machine_resynced',
				id: 'vm1',
				inputs: [
					{ type: 'session_started', ref: REMOTE },
					{ type: 'ask_opened', ask: permissionAsk('vm1:a1', REMOTE) },
				],
			});
		};

		const first = setup();

		connect(first);
		await first.pass(10);
		expect(first.service.sent).toHaveLength(1);
		first.push.stop();

		const second = setup({ file: first.file });

		connect(second);
		await second.pass(20);
		expect(second.service.sent).toHaveLength(0);
	});
});
