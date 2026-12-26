import { describe, expect, it } from 'bun:test';
import {
	AnnouncementQueue,
	Announcer,
	type News,
	type SessionLineNews,
	LOW_MAX_WAIT_MS,
	MAX_WAIT_MS,
	RETRY_MS,
} from './announcer.js';
import { Observer } from './observer.js';
import type { HaikuClient } from './providers/haiku.js';
import type { JevClient } from './providers/jev.js';
import { centreOf } from './rules/workspace-rules.js';
import { ANNOUNCED_OPEN_LABEL, ANNOUNCED_OPEN_MS } from './session/announced-offer.js';
import { WorkspaceSession } from './session/session.js';
import {
	action,
	deferred,
	fakeBrowser,
	fakeClock,
	manifestOf,
	mutation,
	tick,
	view,
} from './test-support.js';

const admins = action({ id: 'admins', label: 'Show me the admins', tool: 'users-table' });

const news = (overrides: Partial<News> = {}): News => ({
	id: 'a1',
	text: 'The checkout task is done',
	priority: 'normal',
	...overrides,
});

const openAnnounced = (session: WorkspaceSession, announcementId: string, turnId: string) =>
	session.perform({ type: 'open_announced', announcementId, turnId });

/** A real confirmation waiting on a root action, as a click or a turn would leave it. */
const askToConfirm = (session: WorkspaceSession) =>
	session.perform({
		type: 'execute',
		action: { ...admins, confirm: 'Show the admins?' },
		paneId: null,
		resultId: null,
		args: {},
		turnId: 't1',
		source: 'click',
	});

const message = action({
	id: 'message',
	label: 'Message the team',
	tool: 'users-table',
	placement: 'replace',
	params: { text: { type: 'text', verbatim: true, dictate: true } },
});

/** A session with a browser, a clock the test moves, and an announcer whose "someone is talking" it controls. */
const setup = async ({ isOn = true, greets = true } = {}) => {
	const clock = fakeClock();
	let isTalking = false;
	/** A test that runs a real turn points this at its observer */
	let turning = () => false;
	const session = new WorkspaceSession({ id: 's1', clock });
	let slow: Promise<unknown> = Promise.resolve();
	const browser = fakeBrowser(session, {
		'slow-table': async () => {
			await slow;

			return view({ title: 'Slow' });
		},
		'users-table': () => view({ title: 'Admins', actions: [message] }),
		'task-detail': () => view({ title: 'Checkout task', spokenTitle: 'the checkout task' }),
		'save-user': () => mutation({ status: 'done', speech: 'Saved.' }),
	});
	const greet = () =>
		session.perform({
			type: 'hello',
			manifest: manifestOf(
				{
					'slow-table': 'view',
					'users-table': 'view',
					'task-detail': 'view',
					'save-user': 'mutation',
				},
				[admins],
			),
		});

	if (greets) {
		await greet();
	}

	const spoken: string[] = [];
	const lines: string[] = [];
	const announcer = new Announcer({
		session,
		voice: {
			isOn,
			get isBusy() {
				return isTalking;
			},
			announce: (text: string) => void spoken.push(text),
			sayLine: (text: string) => void lines.push(text),
		},
		isTurning: () => turning(),
		clock,
	});
	const announced = () => browser.sent.flatMap((m) => (m.type === 'announce' ? [m.text] : []));

	return {
		session,
		browser,
		announcer,
		spoken,
		lines,
		announced,
		clock,
		greet,
		/** Long enough for a waiting announcement to look again, and for what it starts to finish */
		retry: async () => {
			clock.advance(RETRY_MS);
			await tick();
		},
		setTalking: (value: boolean) => {
			isTalking = value;
		},
		/** A click whose tool answers only once `release` settles: it holds the session queue until then */
		holdQueue: (release: Promise<unknown>) => {
			slow = release;

			return session.perform({
				type: 'execute',
				action: action({ id: 'slow', tool: 'slow-table' }),
				paneId: null,
				resultId: null,
				args: {},
				turnId: 'slow',
				source: 'click',
			});
		},
		watchTurns: (observer: Observer) => {
			turning = () => observer.isTurning;
		},
	};
};

const observerOf = (session: WorkspaceSession, jev: JevClient): Observer => {
	const haiku: HaikuClient = { fill: async () => ({}), reply: async () => '' };

	return new Observer({
		session,
		jev,
		haiku,
		confMin: 0.6,
		canTalk: () => true,
		compose: () => false,
	});
};

describe('AnnouncementQueue', () => {
	it('urgent cuts ahead of normal and low; the same priority keeps arrival order', () => {
		const queue = new AnnouncementQueue();
		queue.add(news({ id: 'n1', priority: 'normal' }), 0);
		queue.add(news({ id: 'l1', priority: 'low' }), 0);
		queue.add(news({ id: 'n2', priority: 'normal' }), 0);
		queue.add(news({ id: 'u1', priority: 'urgent' }), 0);

		const order = [1, 2, 3, 4].map(() => queue.next()?.id);

		expect(order).toEqual(['u1', 'n1', 'n2', 'l1']);
	});

	it('an id seen before → duplicate, whether it is still queued or already said', () => {
		const queue = new AnnouncementQueue();
		const first = queue.add(news(), 0).result;
		const whileQueued = queue.add(news(), 0).result;
		queue.next();
		const afterSaid = queue.add(news({ text: 'Different words, same id' }), 0).result;

		expect([first, whileQueued, afterSaid]).toEqual(['queued', 'duplicate', 'duplicate']);
		expect(queue.size).toBe(0);
	});

	it('a low one that waited past its limit is dropped; a normal one that waited as long is not', () => {
		const queue = new AnnouncementQueue();
		queue.add(news({ id: 'low', priority: 'low' }), 0);
		queue.add(news({ id: 'normal', priority: 'normal' }), 0);

		const dropped = queue.dropExpired(LOW_MAX_WAIT_MS + 1).map((a) => a.id);

		expect(dropped).toEqual(['low']);
		expect(queue.next()?.id).toBe('normal');
	});

	it('expired unsaid → a resend later is welcome, not a duplicate', () => {
		const queue = new AnnouncementQueue();
		queue.add(news({ priority: 'low' }), 0);

		queue.dropExpired(LOW_MAX_WAIT_MS + 1);

		expect(queue.add(news({ priority: 'low' }), LOW_MAX_WAIT_MS + 1).result).toBe('queued');
	});

	it('normal and urgent ones are stale past the longer limit, never replayed as new', () => {
		const queue = new AnnouncementQueue();
		queue.add(news({ id: 'normal', priority: 'normal' }), 0);
		queue.add(news({ id: 'urgent', priority: 'urgent' }), 0);

		const atLimit = queue.dropExpired(MAX_WAIT_MS).map((a) => a.id);
		const pastIt = queue.dropExpired(MAX_WAIT_MS + 1).map((a) => a.id);

		expect(atLimit).toEqual([]);
		expect(pastIt).toEqual(['urgent', 'normal']);
	});

	it('full of news at least as important → the new one is dropped, and a resend later is welcome', () => {
		const queue = new AnnouncementQueue();

		for (let i = 0; i < 20; i += 1) {
			queue.add(news({ id: `n${i}` }), 0);
		}

		const full = queue.add(news({ id: 'late', priority: 'low' }), 0);
		queue.next();
		const resent = queue.add(news({ id: 'late', priority: 'low' }), 0);

		expect(full).toEqual({ result: 'dropped', evicted: null });
		expect(resent.result).toBe('queued');
	});

	it('full, and a more important one arrives → it is queued and the least urgent is evicted', () => {
		const queue = new AnnouncementQueue();
		queue.add(news({ id: 'low', priority: 'low' }), 0);

		for (let i = 0; i < 19; i += 1) {
			queue.add(news({ id: `n${i}` }), 0);
		}

		const added = queue.add(news({ id: 'u', priority: 'urgent' }), 0);

		expect(added.result).toBe('queued');
		expect(added.evicted?.id).toBe('low');
		expect(queue.peek()?.id).toBe('u');
		queue.next();
		expect(queue.add(news({ id: 'low', priority: 'low' }), 0).result).toBe('queued');
	});
});

describe('Announcer: a line of the session on screen', () => {
	const open = { tool: 'users-table', args: {} };
	const line = (
		id: string,
		turn: string,
		text: string,
		more: Partial<SessionLineNews['line']> = {},
	): SessionLineNews => ({
		...news({ id, text: `Store: ${text}`, open }),
		line: { turn, text, isAsking: false, ...more },
	});
	const openAdmins = (session: WorkspaceSession) =>
		session.perform({
			type: 'execute',
			action: admins,
			paneId: null,
			resultId: null,
			args: {},
			turnId: 't1',
			source: 'click',
		});

	it('its card is in play → said as written, not as news', async () => {
		const { session, announcer, spoken, lines } = await setup();
		await openAdmins(session);

		announcer.announce(line('l1', 'a', 'Fixed. Push it?'));
		await tick();

		expect(lines).toEqual(['Fixed. Push it?']);
		expect(spoken).toEqual([]);
	});

	it('its card went while it waited → named news', async () => {
		const { session, announcer, spoken, lines, setTalking, retry } = await setup();
		await openAdmins(session);
		setTalking(true);
		announcer.announce(line('l1', 'a', 'Fixed.'));
		await session.perform({
			type: 'execute',
			action: action({ id: 'task', label: 'Open the task', tool: 'task-detail' }),
			paneId: null,
			resultId: null,
			args: {},
			turnId: 't2',
			source: 'click',
		});
		setTalking(false);
		await retry();

		expect(lines).toEqual([]);
		expect(spoken).toEqual(['Store: Fixed.']);
	});

	it('a plain line → no toast, and what other news offered to open stays', async () => {
		const { session, announcer, announced, lines, retry } = await setup();
		await openAdmins(session);
		const elsewhere = { tool: 'task-detail', args: {} };
		announcer.announce(news({ id: 'n1', text: 'Checkout asks: push it?', open: elsewhere }));
		await tick();

		announcer.announce(line('l1', 'a', 'Checking.'));
		await retry();

		expect(lines).toEqual(['Checking.']);
		expect(announced()).toEqual(['Checkout asks: push it?']);
		expect(session.askedElsewhere).toMatchObject(elsewhere);
	});

	it('a line that asks → a "yes" is for it, no longer for the other news', async () => {
		const { session, announcer, lines, retry } = await setup();
		await openAdmins(session);
		announcer.announce(
			news({
				id: 'n1',
				text: 'Checkout asks: push it?',
				open: { tool: 'task-detail', args: {} },
			}),
		);
		await tick();

		announcer.announce(line('l1', 'a', 'Merge it?', { isAsking: true }));
		await retry();

		expect(lines).toEqual(['Merge it?']);
		expect(session.askedElsewhere).toBeNull();
	});

	it('a confirmation waits → the line is held until it is answered', async () => {
		const { session, announcer, lines, retry } = await setup();
		await openAdmins(session);
		await askToConfirm(session);

		announcer.announce(line('l1', 'a', 'Fixed.'));
		await retry();
		const whileAsking = [...lines];
		await session.perform({
			type: 'confirm',
			answer: 'no',
			pendingId: session.state.pending?.id ?? '',
			turnId: 't2',
			source: 'click',
		});
		await retry();

		expect(whileAsking).toEqual([]);
		expect(lines).toEqual(['Fixed.']);
	});

	it('an ask answered on screen while it waited → never said', async () => {
		const { session, announcer, lines, spoken, setTalking, retry } = await setup();
		await openAdmins(session);
		let isAnswered = false;
		setTalking(true);
		announcer.announce(
			line('l1', 'a', 'May I run it?', { isAsking: true, isStale: () => isAnswered }),
		);

		await tick();

		isAnswered = true;
		setTalking(false);
		await retry();

		expect([...lines, ...spoken]).toEqual([]);
		expect(announcer.waiting).toBe(0);
	});

	it('voice off by then → not said', async () => {
		const { session, announcer, spoken, lines } = await setup({ isOn: false });
		await openAdmins(session);

		announcer.announce(line('l1', 'a', 'Fixed.'));
		await tick();

		expect([...lines, ...spoken]).toEqual([]);
	});

	it('held while someone talks → the newest of each turn, in order', async () => {
		const { session, announcer, lines, setTalking, retry } = await setup();
		await openAdmins(session);
		setTalking(true);
		announcer.announce(line('l1', 'a', 'Checking.'));
		announcer.announce(line('l2', 'a', 'Fixed.'));
		announcer.announce(line('l3', 'b', 'Checking again.'));

		setTalking(false);
		await tick();
		await retry();
		await retry();

		expect(lines).toEqual(['Fixed.', 'Checking again.']);
	});
});

describe('Announcer', () => {
	it('idle → shown and spoken at once', async () => {
		const { announcer, spoken, announced } = await setup();

		expect(announcer.announce(news())).toBe('queued');
		await tick();

		expect(spoken).toEqual(['The checkout task is done']);
		expect(announced()).toEqual(['The checkout task is done']);
	});

	it('someone talking → held until it is quiet, then said once', async () => {
		const { announcer, spoken, setTalking, retry } = await setup();
		setTalking(true);

		announcer.announce(news());
		await retry();
		const whileTalking = [...spoken];
		setTalking(false);
		await retry();

		expect(whileTalking).toEqual([]);
		expect(spoken).toEqual(['The checkout task is done']);
	});

	it('mid-turn → never said until the turn has answered', async () => {
		const { session, announcer, spoken, watchTurns, retry } = await setup();
		const jevHold = deferred<void>();
		const jev: JevClient = {
			ask: async () => {
				await jevHold.promise;

				return {
					action: { choice: 'root.admins', confidence: 0.9, probabilities: { 'root.admins': 0.9 } },
				};
			},
		};
		const observer = observerOf(session, jev);
		watchTurns(observer);
		const order: string[] = [];
		const turn = observer
			.say({ text: 'show me the admins', source: 'typed' })
			.then(() => order.push('turn'));
		await tick();

		announcer.announce(news());
		await retry();
		const midTurn = [...spoken];
		jevHold.resolve();
		await turn;
		await retry();
		order.push(...spoken);

		expect(midTurn).toEqual([]);
		expect(order).toEqual(['turn', 'The checkout task is done']);
	});

	it('waits behind work already in the session queue: never lands between the steps of a click', async () => {
		const { announcer, announced, holdQueue } = await setup();
		const click = deferred<void>();
		const order: string[] = [];
		void holdQueue(click.promise).then(() => order.push('click'));

		announcer.announce(news());
		await tick();
		order.push(...announced());
		click.resolve();
		await tick();
		order.push(...announced());

		expect(order).toEqual(['click', 'The checkout task is done']);
	});

	it('several waiting → urgent first, then the rest one at a time', async () => {
		const { announcer, spoken, setTalking, retry } = await setup();
		setTalking(true);
		announcer.announce(news({ id: 'n', text: 'Store front is waiting on you' }));
		announcer.announce(news({ id: 'u', text: 'The deploy failed', priority: 'urgent' }));

		setTalking(false);
		await tick();
		await retry();
		await retry();

		expect(spoken).toEqual(['The deploy failed', 'Store front is waiting on you']);
	});

	it('a low one that never found a quiet moment → dropped, never said late', async () => {
		const { announcer, spoken, setTalking, retry, clock } = await setup();
		setTalking(true);
		announcer.announce(news({ priority: 'low' }));
		await tick();

		clock.advance(LOW_MAX_WAIT_MS + 1);
		await tick();
		setTalking(false);
		await retry();

		expect(spoken).toEqual([]);
		expect(announcer.waiting).toBe(0);
	});

	it('a confirmation waiting → normal news held until it is answered; urgent news is not', async () => {
		const { session, announcer, spoken, retry } = await setup();
		await askToConfirm(session);

		announcer.announce(news({ id: 'n', text: 'Store front is waiting on you' }));
		announcer.announce(news({ id: 'u', text: 'The deploy failed', priority: 'urgent' }));
		await retry();
		await retry();
		const whileAsking = [...spoken];
		await session.perform({
			type: 'confirm',
			answer: 'no',
			pendingId: session.state.pending?.id ?? '',
			turnId: 't2',
			source: 'click',
		});
		await retry();
		await retry();

		expect(whileAsking).toEqual(['The deploy failed']);
		expect(spoken).toEqual(['The deploy failed', 'Store front is waiting on you']);
	});

	it('voice off → shown on screen, never spoken', async () => {
		const { announcer, announced, spoken } = await setup({ isOn: false });

		announcer.announce(news());
		await tick();

		expect(spoken).toEqual([]);
		expect(announced()).toEqual(['The checkout task is done']);
	});

	it('a browser connected but not yet said hello → held, then shown once it has', async () => {
		const { announcer, announced, greet, retry } = await setup({ greets: false });

		announcer.announce(news());
		await retry();
		const beforeHello = announced().length;
		await greet();
		await retry();

		expect(beforeHello).toBe(0);
		expect(announced()).toHaveLength(1);
	});

	it('news while the person dictates → held, urgent too, and said after a cancel', async () => {
		const { session, announcer, announced, retry } = await setup();
		await session.perform({
			type: 'execute',
			action: admins,
			paneId: null,
			resultId: null,
			args: {},
			turnId: 't1',
			source: 'click',
		});
		const [pane] = centreOf(session.state);
		await session.perform({
			type: 'click',
			paneId: pane?.id ?? '',
			resultId: pane?.resultId ?? '',
			actionId: 'message',
			turnId: 't2',
		});
		const wasDictating = session.isDictating;

		announcer.announce(news({ id: 'u', text: 'The deploy failed', priority: 'urgent' }));
		announcer.announce(news({ id: 'n', text: 'Store front is waiting on you' }));
		await retry();
		const whileDictating = announced();
		await session.perform({ type: 'dictation', op: 'cancel', turnId: null });
		await retry();
		await retry();

		expect(wasDictating).toBe(true);
		expect(whileDictating).toEqual([]);
		expect(announced()).toEqual(['The deploy failed', 'Store front is waiting on you']);
	});

	it('stopped while a delivery waits behind other work → nothing is said and nothing polls again', async () => {
		const { announcer, spoken, holdQueue, retry } = await setup();
		const click = deferred<void>();
		void holdQueue(click.promise);
		announcer.announce(news());
		// Nothing outside shows a delivery waiting in the queue: give it a moment to get there
		await tick();

		announcer.stop();
		click.resolve();
		await retry();

		expect(spoken).toEqual([]);
		expect(announcer.waiting).toBe(0);
	});

	it('the same id sent twice → said once', async () => {
		const { announcer, spoken, retry } = await setup();

		announcer.announce(news());
		const again = announcer.announce(news());
		await retry();

		expect(again).toBe('duplicate');
		expect(spoken).toEqual(['The checkout task is done']);
	});
});

describe('Announcer: open it', () => {
	const withTarget = news({ open: { tool: 'task-detail', args: { id: 'checkout' } } });

	it('a target → a root action and a chip for it, and the browser gets the chip label', async () => {
		const { session, announcer, browser } = await setup();

		announcer.announce(withTarget);
		await tick();

		const root = session.roots()[0];
		expect(root?.tool).toBe('task-detail');
		expect(root?.args).toEqual({ id: 'checkout' });
		expect(root?.label).toContain('just announced: The checkout task is done');
		expect(browser.lastView()?.suggestions.some((s) => s.label === ANNOUNCED_OPEN_LABEL)).toBe(
			true,
		);
		expect(browser.sent.find((m) => m.type === 'announce')).toMatchObject({
			openLabel: ANNOUNCED_OPEN_LABEL,
		});
	});

	it('parentheses in the news → the chip still reads only the open label', async () => {
		const { announcer, browser } = await setup();

		announcer.announce({ ...withTarget, text: 'Deploy (prod) finished' });
		await tick();

		const chips = browser.lastView()?.suggestions.map((s) => s.label) ?? [];
		expect(chips).toContain(ANNOUNCED_OPEN_LABEL);
		expect(chips.some((label) => label.includes('prod'))).toBe(false);
	});

	it('"open it" → Jev is offered the announced target, and it opens', async () => {
		const { session, announcer, browser } = await setup();
		announcer.announce(withTarget);
		await tick();
		const offered: string[][] = [];
		const jev: JevClient = {
			ask: async (_state, questions) => {
				const keys = Object.keys(questions.action?.criteria ?? {});
				offered.push(keys);
				const choice = keys.find((k) => k.startsWith('root.announced-')) ?? 'unsupported';

				return { action: { choice, confidence: 0.95, probabilities: { [choice]: 0.95 } } };
			},
		};
		const observer = observerOf(session, jev);

		await observer.say({ text: 'open it', source: 'typed' });

		expect(offered[0]?.some((k) => k.startsWith('root.announced-'))).toBe(true);
		expect(browser.lastView()?.groups[0]?.panes[0]?.title).toBe('Checkout task');
		expect(session.roots().map((r) => r.id)).toEqual(['admins']);
	});

	it("an older toast's Open after newer news replaced its target → refused, the newer target untouched", async () => {
		const { session, announcer, retry } = await setup();
		announcer.announce({ ...withTarget, id: 'first' });
		await tick();
		announcer.announce({ ...withTarget, id: 'second', text: 'The second task is done' });
		await retry();

		const older = await openAnnounced(session, 'first', 't1');
		const latest = await openAnnounced(session, 'second', 't2');
		const again = await openAnnounced(session, 'second', 't3');

		expect(older).toMatchObject({ status: 'refused', code: 'STALE_ACTION' });
		expect(latest.status).toBe('done');
		expect(again).toMatchObject({ status: 'refused', code: 'STALE_ACTION' });
	});

	it('Open while a confirmation waits → opens, and says out loud that the question was dropped', async () => {
		const { session, announcer } = await setup();
		announcer.announce({ ...withTarget, priority: 'urgent' });
		await tick();
		await askToConfirm(session);

		const outcome = await openAnnounced(session, 'a1', 't2');

		expect(outcome.status).toBe('done');
		expect(outcome.speech).toStartWith("Okay, I won't show me the admins.");
		expect(session.state.pending).toBeNull();
	});

	it('running it opens the target once; afterwards it is no longer offered', async () => {
		const { session, announcer, browser } = await setup();
		announcer.announce(withTarget);
		await tick();
		const root = session.roots()[0];

		if (!root) {
			throw new Error('no announced action');
		}

		const outcome = await session.perform({
			type: 'execute',
			action: root,
			paneId: null,
			resultId: null,
			args: root.args,
			turnId: 't9',
			source: 'transcript',
		});

		expect(outcome.status).toBe('done');
		expect(browser.lastView()?.groups[0]?.panes[0]?.title).toBe('Checkout task');
		expect(session.roots().map((r) => r.id)).toEqual(['admins']);
	});

	it('it expires: a minute later "open it" no longer means that announcement', async () => {
		const { session, announcer, clock } = await setup();
		announcer.announce(withTarget);
		await tick();

		clock.advance(ANNOUNCED_OPEN_MS + 1);

		expect(session.roots().map((r) => r.id)).toEqual(['admins']);
	});

	it('news without a target after one with → the earlier chip is gone from the screen', async () => {
		const { announcer, browser, retry } = await setup();
		announcer.announce(withTarget);
		await tick();

		announcer.announce(news({ id: 'a2', text: 'Store front is waiting on you' }));
		await retry();

		expect(browser.lastView()?.suggestions.some((s) => s.label === ANNOUNCED_OPEN_LABEL)).toBe(
			false,
		);
	});

	it('a target that is not a view here → announced without a chip', async () => {
		const { session, announcer, browser } = await setup();

		announcer.announce(news({ open: { tool: 'save-user', args: {} } }));
		await tick();

		expect(session.roots().map((r) => r.id)).toEqual(['admins']);
		expect(browser.sent.find((m) => m.type === 'announce')).toMatchObject({ openLabel: null });
	});
});
