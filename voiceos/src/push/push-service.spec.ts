import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { permissionAsk, worktree } from '../../test/support/reduce.js';
import { configureLog } from '../log.js';
import { createLiveSession } from '../os/live-session.js';
import { LOOK_KEPT_MS, SessionRegistry } from '../os/registry.js';
import { fakeClock, fakeJev, fakeOmnio, fakeSocket, quietHaiku, tick } from '../os/test-support.js';
import type { Input } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import { Store } from '../state/store.js';
import { planResync } from '../remote/resync.js';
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

const linkRemote = (store: Store) => {
	store.dispatch({ type: 'machines', machines: [VM1] });
	store.dispatch({
		type: 'worktrees',
		worktrees: [worktree(FRONT), worktree(CHECKOUT), worktree(REMOTE)],
	});
	store.dispatch({ type: 'activate', ref: REMOTE });
	store.dispatch({
		type: 'machine_resynced',
		id: 'vm1',
		inputs: [{ type: 'session_started', ref: REMOTE }],
	});
};

interface SetupOptions {
	file?: string;
	phones?: string[];
	// Left out: the looks the spec sets by hand.
	lookOf?: (clock: ReturnType<typeof fakeClock>) => (phoneId?: string) => number | null;
}

const setup = ({ file = '', phones = ['p1'], lookOf }: SetupOptions = {}) => {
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

	const reads = { count: 0 };
	const push = createPush({
		file,
		subscribe: (listener) => store.subscribe(listener),
		readState: () => {
			reads.count += 1;

			return store.state;
		},
		lastLook:
			lookOf?.(clock) ??
			((phoneId) => {
				const times = phoneId ? [looks.get(phoneId)] : [...looks.values()];
				const known = times.filter((at) => at !== undefined);

				return known.length > 0 ? Math.max(...known) : null;
			}),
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
		reads,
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
			body: 'It wants to run a command.',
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

		expect(await read()).toMatchObject({ body: 'Should I push it?' });
	});

	it('a line said, then a permission → the line under it, never the message', async () => {
		const { store, ask, pass, read } = setup();

		store.dispatch({ type: 'send', ref: FRONT, text: 'go on' });
		store.dispatch({ type: 'turn_started', ref: FRONT });
		store.dispatch({
			type: 'assistant_text',
			ref: FRONT,
			text: "<spoken>The tests pass.</spoken>\n\nI'll run curl -H secret now.",
		});
		ask('a1');
		await pass(7);

		expect(await read()).toMatchObject({ body: 'It wants to run a command.\nThe tests pass.' });
	});

	it('a line that ends by asking → its question first', async () => {
		const { endTurn, pass, read } = setup();

		endTurn(FRONT, '<spoken asks>The test is fixed. Should I push it?</spoken>');
		await pass(7);

		expect(await read()).toMatchObject({ body: 'Should I push it?\nThe test is fixed.' });
	});

	it('a session that streams all along → looked at once a second, not at every word', async () => {
		const { store, ask, pass, service, reads } = setup();

		ask('a1', CHECKOUT);
		store.dispatch({ type: 'send', ref: FRONT, text: 'go' });

		const before = reads.count;

		for (let second = 0; second < 10; second += 1) {
			for (let word = 0; word < 40; word += 1) {
				store.dispatch({ type: 'text_delta', ref: FRONT, text: 'word ' });
			}

			await pass(1);
		}

		expect(service.sent).toHaveLength(1);
		// A check a second, and what one sent and its text read.
		expect(reads.count - before).toBeLessThan(20);
	});
});

describe('the same session again', () => {
	it('a question answered, then another → rings for each', async () => {
		const { endTurn, pass, service } = setup();

		endTurn(FRONT, 'Should I push it?');
		await pass(10);
		endTurn(FRONT, 'Should I open a pull request?');
		await pass(10);
		expect(service.sent).toHaveLength(2);
	});

	it('a second blocked call → rings again', async () => {
		const { store, pass, service } = setup();
		const deny = () =>
			store.dispatch({ type: 'denied', ref: FRONT, toolName: 'Bash', summary: 'git push' });

		deny();
		await pass(10);
		deny();
		await pass(10);
		expect(service.sent).toHaveLength(2);
	});

	it('a blocked call told and left there → a later reply that asks still rings', async () => {
		const { store, endTurn, pass, service, read } = setup();

		store.dispatch({ type: 'denied', ref: FRONT, toolName: 'Bash', summary: 'git push' });
		await pass(10);
		expect(await read()).toMatchObject({ body: 'A call it tried was blocked.' });

		endTurn(FRONT, 'Should I push it?');
		await pass(10);
		expect(service.sent).toHaveLength(2);
		expect(await read()).toMatchObject({ body: 'Should I push it?' });
	});

	it('a task that asks and is marked as waiting too → one word', async () => {
		const { store, pass, service } = setup();
		const TASK = `${FRONT}#1`;

		store.dispatch(listed([task()]));
		store.dispatch({ type: 'session_started', ref: TASK });
		store.dispatch({ type: 'send', ref: TASK, text: 'go on' });
		store.dispatch({ type: 'turn_started', ref: TASK });
		store.dispatch({ type: 'turn_ended', ref: TASK, costUsd: 0, text: 'Which one?' });
		await pass(2);
		store.dispatch(listed([task({ status: 'needs_you' })]));
		await pass(120);
		expect(service.sent).toHaveLength(1);
	});

	it('marked as waiting only once its question was told → still one word', async () => {
		const { store, pass, service } = setup();
		const TASK = `${FRONT}#1`;

		store.dispatch(listed([task()]));
		store.dispatch({ type: 'session_started', ref: TASK });
		store.dispatch({ type: 'send', ref: TASK, text: 'go on' });
		store.dispatch({ type: 'turn_started', ref: TASK });
		store.dispatch({ type: 'turn_ended', ref: TASK, costUsd: 0, text: 'Which one?' });
		await pass(20);
		expect(service.sent).toHaveLength(1);
		store.dispatch(listed([task({ status: 'needs_you' })]));
		await pass(60);
		expect(service.sent).toHaveLength(1);
	});

	it('several, then several more → the second counts all that is open', async () => {
		const { store, ask, pass, read } = setup();

		linkRemote(store);
		ask('a1');
		ask('a2', CHECKOUT);
		await pass(10);
		store.dispatch(listed([task({ status: 'needs_you' }), task({ n: 2, status: 'needs_you' })]));
		await pass(10);
		expect(await read()).toMatchObject({ title: '4 sessions need you' });
	});
});

describe('a machine out of reach', () => {
	it('gone before the phone could be told → told when it is back; told already → not again', async () => {
		const { store, pass, service, ask } = setup();

		linkRemote(store);
		service.answers.push('offline');
		ask('vm1:a1', REMOTE);
		await pass(8);
		expect(service.sent).toHaveLength(1);

		const flap = async () => {
			store.dispatch({ type: 'machine_status', id: 'vm1', status: 'unreachable' });
			await pass(60);
			store.dispatch({
				type: 'machine_resynced',
				id: 'vm1',
				inputs: [
					{ type: 'session_started', ref: REMOTE },
					{ type: 'ask_opened', ask: permissionAsk('vm1:a1', REMOTE) },
				],
			});
			await pass(20);
		};

		await flap();
		expect(service.sent).toHaveLength(2);
		await flap();
		expect(service.sent).toHaveLength(2);
	});

	it('gone while the message is on its way → it did ring: not again', async () => {
		const { store, pass, service, ask } = setup();

		linkRemote(store);
		const release = service.hold();

		ask('vm1:a1', REMOTE);
		await pass(8);
		store.dispatch({ type: 'machine_status', id: 'vm1', status: 'unreachable' });
		await pass(2);
		release(201);
		await pass(2);
		store.dispatch({
			type: 'machine_resynced',
			id: 'vm1',
			inputs: [
				{ type: 'session_started', ref: REMOTE },
				{ type: 'ask_opened', ask: permissionAsk('vm1:a1', REMOTE) },
			],
		});
		await pass(20);
		expect(service.sent).toHaveLength(1);
	});
});

describe('its server restarted while', () => {
	const TASK = `${REMOTE}#1`;
	const withTask = {
		type: 'worktrees',
		worktrees: [
			worktree(FRONT),
			worktree(CHECKOUT),
			{ ...worktree(REMOTE), tasks: [task({ status: 'done' })] },
		],
	} satisfies Input;
	const restart = (store: Store) =>
		store.dispatch({
			type: 'machine_resynced',
			id: 'vm1',
			inputs: planResync(store.state, 'vm1', { sessions: [], asks: [], asides: [] } as never)
				.inputs,
		});

	it('a done task had nothing left to do → silent; one at work → rings', async () => {
		const { store, pass, service, read } = setup();

		linkRemote(store);
		store.dispatch(withTask);
		store.dispatch({ type: 'session_started', ref: TASK });
		restart(store);
		await pass(20);
		expect(store.state.sessions[TASK]?.status).toBe('stopped');
		expect(service.sent).toHaveLength(0);

		store.dispatch({ type: 'session_started', ref: TASK });
		store.dispatch({ type: 'send', ref: TASK, text: 'go on' });
		store.dispatch({ type: 'turn_started', ref: TASK });
		restart(store);
		await pass(20);
		expect(service.sent).toHaveLength(1);
		expect(await read()).toMatchObject({
			body: 'Claude stopped with an error. Restart it.\nTidy up',
		});
	});
});

describe('two phones, one of them not reached', () => {
	it('→ the one that rang stays quiet over a restart, the other is still told', async () => {
		const first = setup({ phones: ['p1', 'p2'] });

		first.store.dispatch(listed([task({ status: 'needs_you' })]));
		// p1 is taken, p2 not.
		first.service.answers.push(201, 'offline');
		await first.pass(7);
		expect(first.service.sent).toHaveLength(2);
		first.push.stop();

		const again = setup({ file: first.file, phones: ['p1', 'p2'] });

		again.store.dispatch(listed([task({ status: 'needs_you' })]));
		await again.pass(20);
		expect(again.service.sent.map(({ endpoint }) => endpoint)).toEqual([
			'https://web.push.apple.com/p2',
		]);
	});
});

describe('a file that cannot be written', () => {
	it('→ phones that are gone or removed are still forgotten, and nothing throws', async () => {
		const { file, ask, pass, push, service, revoked } = setup({ phones: ['p1', 'p2'] });

		// A folder in the way of the file it writes first: root is stopped by no permission.
		mkdirSync(`${file}.${process.pid}.tmp`);
		writeFileSync(join(`${file}.${process.pid}.tmp`, 'x'), '');
		service.answers.push(410);
		ask('a1');
		await pass(10);
		expect(push.listPhones()).toEqual(['p2']);

		revoked.add('p2');
		push.endRevoked();
		expect(push.listPhones()).toEqual([]);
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

	it('read on the phone, then locked before the minute is over → silent', async () => {
		const { ask, pass, looks, service, clock } = setup();

		looks.set('p1', clock.now());
		ask('a1');
		await pass(10);
		looks.set('p1', clock.now());
		await pass(2);
		looks.delete('p1');
		await pass(60);
		expect(service.sent).toHaveLength(0);

		ask('a2', CHECKOUT);
		await pass(10);
		expect(service.sent).toHaveLength(1);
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

describe('crew on a screen, as its pages say it', () => {
	it('the phone locked with no last word, just as something came up → rings once its look runs out', async () => {
		const looked: { registry: SessionRegistry | null } = { registry: null };
		const { ask, pass, service } = setup({
			lookOf: (clock) => {
				const registry = new SessionRegistry({
					maxSessions: 1,
					clock,
					create: (id) =>
						createLiveSession(id, {
							jev: fakeJev('none'),
							haiku: quietHaiku,
							readSonioxKey: () => 'key',
							canTalk: () => true,
							transport: fakeOmnio().transport,
							clock,
						}),
				});

				looked.registry = registry;

				return (phoneId) => registry.lastOnScreen(phoneId);
			},
		});
		const { registry } = looked;
		const id = registry?.open({ phoneId: 'p1', origin: ORIGIN }) ?? '';

		registry?.connect(id, fakeSocket());
		registry?.onScreen(id, true);
		ask('a1');
		await pass(LOOK_KEPT_MS / 1000 - 1);
		expect(service.sent).toHaveLength(0);
		await pass(3);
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
		endTurn(FRONT, '<spoken>The search is faster.</spoken>\n\nAll of it.');
		await pass(10);
		expect(service.sent.map(({ endpoint }) => endpoint)).toEqual(['https://web.push.apple.com/p2']);
		expect(await read()).toMatchObject({
			title: 'store-front/main finished',
			body: 'The search is faster.',
		});
		expect(service.sent[0]?.headers.get('urgency')).toBe('normal');
	});

	it('at work again within the moment → silent', async () => {
		const { push, endTurn, store, pass, service } = setup();

		push.setWantsFinished('p1', true);
		endTurn(FRONT, 'Done.');
		store.dispatch({ type: 'send', ref: FRONT, text: 'and the tests' });
		await pass(20);
		expect(service.sent).toHaveLength(0);

		endTurn(CHECKOUT, 'Done.');
		await pass(10);
		expect(service.sent).toHaveLength(1);
	});

	it('crew left open on the computer → rings a minute on, as a need does', async () => {
		const { push, endTurn, looks, clock, pass, service } = setup();

		push.setWantsFinished('p1', true);
		endTurn(FRONT, 'Done.');
		looks.set('computer', clock.now());
		await pass(50);
		expect(service.sent).toHaveLength(0);
		await pass(15);
		expect(service.sent).toHaveLength(1);
		await pass(200);
		expect(service.sent).toHaveLength(1);
	});

	it('on another machine while its link was down → told when it is back', async () => {
		const { push, store, pass, read } = setup();

		linkRemote(store);
		push.setWantsFinished('p1', true);
		store.dispatch({ type: 'send', ref: REMOTE, text: 'go on' });
		store.dispatch({ type: 'turn_started', ref: REMOTE });
		store.dispatch({ type: 'machine_status', id: 'vm1', status: 'unreachable' });
		await pass(30);
		store.dispatch({
			type: 'machine_resynced',
			id: 'vm1',
			inputs: [
				{ type: 'session_started', ref: REMOTE },
				{ type: 'turn_ended', ref: REMOTE, costUsd: 0, text: 'Done.' },
			],
		});
		await pass(10);
		expect(await read()).toMatchObject({
			title: 'vm1:signals/main finished',
			body: 'Done.',
		});
	});

	it('told beside sessions that still ask → as pressing as they are', async () => {
		const { push, endTurn, pass, service, read, store } = setup();

		store.dispatch(listed([task({ status: 'needs_you' })]));
		push.setWantsFinished('p1', true);
		await pass(10);
		endTurn(FRONT, 'Done.');
		endTurn(CHECKOUT, 'Done.');
		await pass(10);
		expect(await read()).toMatchObject({ title: '1 session needs you, 2 finished' });
		expect(service.sent.at(-1)?.headers.get('urgency')).toBe('high');
		expect(service.sent.at(-1)?.headers.get('ttl')).toBe('86400');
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

	it('offline for long → said on the phone, tried on while it is open; back → told, once', async () => {
		const { ask, pass, service, push } = setup();

		service.answers.push(...Array.from({ length: 6 }, () => 'offline' as const));
		ask('a1');
		await pass(300);
		expect(push.read('p1')?.hasFailed).toBe(true);
		ask('a2', CHECKOUT);
		await pass(600);

		expect(service.sent).toHaveLength(7);
		expect(push.read('p1')?.hasFailed).toBe(false);
	});

	it('offline, then crew opened on the computer → still said on the phone, and no try the sooner', async () => {
		const { ask, pass, service, push, looks, clock } = setup({ phones: ['p1'] });

		service.answers.push(...Array.from({ length: 9 }, () => 'offline' as const));
		ask('a1');
		await pass(43);
		expect(service.sent).toHaveLength(3);
		looks.set('computer', clock.now());
		await pass(60);
		expect(service.sent).toHaveLength(3);
		expect(push.read('p1')?.hasFailed).toBe(true);
	});

	it('an address in the file that is none → rests between tries like any failure', async () => {
		const { file, push } = setup();
		const kept = JSON.parse(readFileSync(file, 'utf8')) as {
			subscriptions: { endpoint: string }[];
		};

		push.stop();
		kept.subscriptions[0]!.endpoint = 'damaged';
		writeFileSync(file, JSON.stringify(kept));
		const again = setup({ file });

		again.ask('a1');
		await again.pass(60);
		expect(again.push.read('p1')?.hasFailed).toBe(true);
	});

	it('answered after failures → the next one goes at once', async () => {
		const { ask, answer, pass, service } = setup();

		service.answers.push(500, 500, 500);
		ask('a1');
		await pass(60);
		answer('a1');
		await pass(2);
		ask('a2');
		await pass(7);
		expect(service.sent).toHaveLength(4);
	});

	it('will never take it → given up, said on the phone', async () => {
		const { ask, pass, service, push } = setup();

		service.answers.push(400);
		ask('a1');
		await pass(300);
		expect(service.sent).toHaveLength(1);
		expect(push.read('p1')?.hasFailed).toBe(true);
	});

	it('slow to answer → one at a time; what came up meanwhile goes after, once', async () => {
		const { ask, pass, service } = setup();
		const release = service.hold();

		ask('a1');
		await pass(8);
		ask('a2', CHECKOUT);
		await pass(8);
		expect(service.sent).toHaveLength(1);

		release(201);
		await pass(60);
		expect(service.sent).toHaveLength(2);
	});

	it('answers for a subscription made anew meanwhile → the new one stays, and is told', async () => {
		const { ask, pass, service, push } = setup();
		const release = service.hold();
		const { target } = fakePhone('https://web.push.apple.com/new');

		ask('a1');
		await pass(8);
		push.subscribe('p1', { ...target, origin: ORIGIN });
		release(410);
		await pass(10);

		expect(push.read('p1')?.hasFailed).toBe(false);
		expect(service.sent.map(({ endpoint }) => endpoint)).toEqual([
			'https://web.push.apple.com/p1',
			target.endpoint,
		]);
	});

	it('crashed again while the first word of it was on its way → told of the second too', async () => {
		const { store, pass, service } = setup();
		const release = service.hold();
		const crash = () => store.dispatch({ type: 'worker_exited', ref: FRONT, error: 'boom' });

		crash();
		await pass(8);
		store.dispatch({ type: 'session_started', ref: FRONT });
		await pass(1);
		crash();
		await pass(1);
		release(201);
		await pass(20);
		expect(service.sent).toHaveLength(2);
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

	it('that turned them on while another is still to hear → only that one, then both', async () => {
		const { ask, pass, service, push } = setup();
		const { target } = fakePhone('https://web.push.apple.com/p2');

		ask('a1');
		await pass(2);
		push.subscribe('p2', { ...target, origin: ORIGIN });
		await pass(20);
		expect(service.sent.map(({ endpoint }) => endpoint)).toEqual(['https://web.push.apple.com/p1']);

		ask('a2', CHECKOUT);
		await pass(20);
		expect(service.sent).toHaveLength(3);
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

	it('its test after a failure: through → the failure is over; gone → forgotten', async () => {
		const { ask, pass, push, service } = setup();

		service.answers.push(400);
		ask('a1');
		await pass(10);
		expect(push.read('p1')?.hasFailed).toBe(true);
		await push.sendTest('p1');
		expect(push.read('p1')?.hasFailed).toBe(false);

		service.answers.push(410);
		expect(await push.sendTest('p1')).toBe('gone');
		expect(push.listPhones()).toEqual([]);
	});

	it('its test answered as gone once it subscribed anew → the new one stays', async () => {
		const { push, service } = setup();
		const release = service.hold();
		const tested = push.sendTest('p1');

		push.subscribe('p1', {
			...fakePhone('https://web.push.apple.com/anew').target,
			origin: ORIGIN,
		});
		release(410);
		await tested;
		expect(push.listPhones()).toEqual(['p1']);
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
