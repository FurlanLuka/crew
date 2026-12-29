import { describe, expect, it } from 'bun:test';
import {
	type Alert,
	isDue,
	listForPhone,
	listHeard,
	LOOKING_MS,
	planForPhone,
	SETTLE_MS,
	settle,
	track,
	type Tracked,
} from './push-track.js';

const REF = 'store-front/main';
const ask: Alert = { id: 'ask:1', ref: REF, kind: 'permission' };
const denial: Alert = { id: `denial:${REF}:1`, ref: REF, kind: 'blocked' };
const task: Alert = { id: 'task:a#1', ref: 'a#1', kind: 'task' };

const EMPTY: Tracked = { waiting: new Map(), told: new Set(), earlier: new Map() };

const step = (
	tracked: Tracked,
	{ alerts, now = 0, again = [] }: { alerts: Alert[]; now?: number; again?: string[] },
) => track({ tracked, alerts, now, canNeedAgain: (id) => again.includes(id) });

const waitingOf = ({ waiting }: Tracked) =>
	[...waiting.values()].map(({ alert, since }) => [alert.id, since]);

describe('track', () => {
	it('a need → waits from when it was first seen, not from each look', () => {
		const first = step(EMPTY, { alerts: [ask], now: 100 });

		expect(waitingOf(step(first, { alerts: [ask], now: 900 }))).toEqual([['ask:1', 100]]);
	});

	it('gone and back → waits from the start again', () => {
		const first = step(EMPTY, { alerts: [ask], now: 100 });
		const gone = step(first, { alerts: [], now: 200 });

		expect(waitingOf(gone)).toEqual([]);
		expect(waitingOf(step(gone, { alerts: [ask], now: 300 }))).toEqual([['ask:1', 300]]);
	});

	it('two of one session → both wait, each from when it came up', () => {
		const one = step(EMPTY, { alerts: [denial], now: 100 });

		expect(waitingOf(step(one, { alerts: [ask, denial], now: 200 }))).toEqual([
			['ask:1', 200],
			[denial.id, 100],
		]);
	});

	it('told, then hidden behind another and back → not told again', () => {
		const told: Tracked = { waiting: new Map(), told: new Set([denial.id]), earlier: new Map() };
		const hidden = step(told, { alerts: [ask, denial] });

		expect(waitingOf(hidden)).toEqual([['ask:1', 0]]);
		expect(waitingOf(step(hidden, { alerts: [denial] }))).toEqual([]);
	});

	it('told, and seen at work since → new when it needs you again', () => {
		const told: Tracked = { waiting: new Map(), told: new Set([task.id]), earlier: new Map() };
		const working = step(told, { alerts: [], again: [task.id] });

		expect(working.told.has(task.id)).toBe(false);
		expect(waitingOf(step(working, { alerts: [task], now: 5 }))).toEqual([[task.id, 5]]);
	});

	it('out of sight → told only if it rang or was seen on a phone; else it starts over', () => {
		const first = step(EMPTY, { alerts: [ask, task] });

		first.waiting.get('ask:1')?.reached.add('p1');
		const gone = step(first, { alerts: [] });

		expect([...gone.told]).toEqual(['ask:1']);
		expect(waitingOf(step(gone, { alerts: [ask, task], now: 9 }))).toEqual([[task.id, 9]]);
	});

	it('the clock set back → waits from now, not until the old time comes round', () => {
		const first = step(EMPTY, { alerts: [ask], now: 9000 });

		expect(waitingOf(step(first, { alerts: [ask], now: 100 }))).toEqual([['ask:1', 100]]);
	});

	it('told ids → the newest 500 kept, and any still open however old', () => {
		const told = new Set(['ask:1', ...Array.from({ length: 600 }, (_, index) => `old:${index}`)]);
		const next = step({ ...EMPTY, told }, { alerts: [ask] }).told;

		expect(next.size).toBe(501);
		expect(next.has('old:599')).toBe(true);
		expect(next.has('old:0')).toBe(false);
		expect(next.has('ask:1')).toBe(true);
	});
});

describe('settle', () => {
	const phones = [
		{ phoneId: 'p1', wantsFinished: false },
		{ phoneId: 'p2', wantsFinished: true },
	];
	const finished: Alert = { id: 'finished:1', ref: 'b/main', kind: 'finished' };

	it('told once every phone it is for had it', () => {
		const tracked = step(EMPTY, { alerts: [ask, finished] });

		tracked.waiting.get('ask:1')?.reached.add('p1');
		tracked.waiting.get('finished:1')?.reached.add('p2');

		const { waiting, told } = settle(tracked, phones);

		expect([...waiting.keys()]).toEqual(['ask:1']);
		expect([...told]).toEqual(['finished:1']);
	});

	it('no phone at all → told', () =>
		expect([...settle(step(EMPTY, { alerts: [ask] }), []).told]).toEqual(['ask:1']));
});

describe('listForPhone', () => {
	const phone = { phoneId: 'p1', wantsFinished: false };
	const idle = { phone, isLookedAt: false, lastLook: null };
	const ids = (alerts: Alert[]) => alerts.map(({ id }) => id);

	it('one a session, its most pressing; a finished turn only if asked for', () => {
		const finished: Alert = { id: 'finished:1', ref: 'b/main', kind: 'finished' };
		const { waiting } = step(EMPTY, { alerts: [ask, denial, task, finished] });

		expect(ids(listForPhone({ ...idle, waiting, now: SETTLE_MS }).send)).toEqual([
			'ask:1',
			task.id,
		]);
		expect(
			ids(
				listForPhone({
					...idle,
					waiting,
					now: SETTLE_MS,
					phone: { ...phone, wantsFinished: true },
				}).send,
			),
		).toContain('finished:1');
	});

	it('had by this phone, or not due yet → nothing', () => {
		const { waiting } = step(EMPTY, { alerts: [ask] });

		expect(listForPhone({ ...idle, waiting, now: SETTLE_MS - 1 })).toEqual({
			send: [],
			seen: [],
			isOpen: true,
		});
		waiting.get('ask:1')?.reached.add('p1');
		expect(listForPhone({ ...idle, waiting, now: SETTLE_MS })).toEqual({
			send: [],
			seen: [],
			isOpen: false,
		});
	});

	it('on its own screen since → seen', () => {
		const { waiting } = step(EMPTY, { alerts: [ask] });

		expect(
			ids(
				listForPhone({ phone, waiting, now: LOOKING_MS, isLookedAt: true, lastLook: 50_000 }).seen,
			),
		).toEqual(['ask:1']);
	});
});

describe('isDue', () => {
	it.each([
		['nobody looking, a moment before', SETTLE_MS - 1, false, false],
		['nobody looking', SETTLE_MS, false, true],
		['crew on a screen', LOOKING_MS - 1, true, false],
		['crew on a screen, a minute on', LOOKING_MS, true, true],
	])('%s → %#', (_name, passed, isLookedAt, expected) =>
		expect(isDue({ since: 1000, now: 1000 + passed, isLookedAt })).toBe(expected),
	);
});

describe('planForPhone', () => {
	it.each([
		['not on its screen', null, 'send'],
		['on its screen before the need, maybe locked since', 900, 'wait'],
		['on its screen as it came up', 1000 + SETTLE_MS - 1, 'wait'],
		['still on its screen after', 1000 + SETTLE_MS, 'seen'],
	] as const)('crew %s → %s', (_name, lastLook, plan) =>
		expect(planForPhone({ since: 1000, lastLook })).toBe(plan),
	);
});

describe('listHeard', () => {
	const HEARD = { reached: ['p1'], joined: [] };
	const heard = { reached: new Set(['p1']), joined: new Set<string>() };

	it('a phone that only joined since → not one that rang: out of sight, it is told to nobody yet', () => {
		const joined = { reached: new Set<string>(), joined: new Set(['p1']) };
		const back = step({ ...EMPTY, earlier: new Map([['ask:1', joined]]) }, { alerts: [ask] });

		expect([...(back.waiting.get('ask:1')?.joined ?? [])]).toEqual(['p1']);
		expect(step(back, { alerts: [] }).told.size).toBe(0);
	});

	it('one phone rang, another still to hear of it → kept over a restart, for that phone alone', () => {
		const phones = ['p1', 'p2'].map((phoneId) => ({ phoneId, wantsFinished: true }));
		const finished: Alert = { id: 'finished:1', ref: 'b/main', kind: 'finished' };
		const before = step(EMPTY, { alerts: [ask, finished] });

		for (const each of before.waiting.values()) {
			each.reached.add('p1');
		}

		// No restart lists a finished turn again.
		expect(listHeard(settle(before, phones))).toEqual({ 'ask:1': HEARD });

		const restarted: Tracked = { ...EMPTY, earlier: new Map([['ask:1', heard]]) };
		// Its machine is not back yet: nothing is forgotten meanwhile.
		const unlisted = step(restarted, { alerts: [] });

		expect(listHeard(unlisted)).toEqual({ 'ask:1': HEARD });

		const back = step(unlisted, { alerts: [ask] });

		expect([...(back.waiting.get('ask:1')?.reached ?? [])]).toEqual(['p1']);
		expect(back.earlier.size).toBe(0);
	});

	it('it can need the developer again → what was heard before counts no more', () => {
		const restarted: Tracked = { ...EMPTY, earlier: new Map([[task.id, heard]]) };

		expect(step(restarted, { alerts: [], again: [task.id] }).earlier.size).toBe(0);
	});
});
