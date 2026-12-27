import { describe, expect, it } from 'bun:test';
import {
	type Alert,
	isDue,
	LOOKING_MS,
	planForPhone,
	SETTLE_MS,
	track,
	type Tracked,
} from './push-track.js';

const REF = 'store-front/main';
const ask: Alert = { id: 'ask:1', ref: REF, kind: 'permission' };
const denial: Alert = { id: `denial:${REF}:1`, ref: REF, kind: 'blocked' };
const task: Alert = { id: 'task:a#1', ref: 'a#1', kind: 'task' };

const EMPTY: Tracked = { waiting: new Map(), told: new Set() };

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

	it('two of one session → only the first waits; the other follows once that is gone', () => {
		const both = step(EMPTY, { alerts: [ask, denial], now: 100 });

		expect(waitingOf(both)).toEqual([['ask:1', 100]]);
		expect(waitingOf(step(both, { alerts: [denial], now: 200 }))).toEqual([[denial.id, 200]]);
	});

	it('told, then hidden behind another and back → not told again', () => {
		const told: Tracked = { waiting: new Map(), told: new Set([denial.id]) };
		const hidden = step(told, { alerts: [ask, denial] });

		expect(waitingOf(hidden)).toEqual([['ask:1', 0]]);
		expect(waitingOf(step(hidden, { alerts: [denial] }))).toEqual([]);
	});

	it('told, and seen at work since → new when it needs you again', () => {
		const told: Tracked = { waiting: new Map(), told: new Set([task.id]) };
		const working = step(told, { alerts: [], again: [task.id] });

		expect(working.told.has(task.id)).toBe(false);
		expect(waitingOf(step(working, { alerts: [task], now: 5 }))).toEqual([[task.id, 5]]);
	});

	it('answered while one phone was still to hear of it → told', () => {
		const first = step(EMPTY, { alerts: [ask] });
		const waiting = first.waiting.get('ask:1');

		if (waiting) {
			waiting.phones = ['p2'];
		}

		expect(step(first, { alerts: [] }).told.has('ask:1')).toBe(true);
	});

	it('told ids → the newest 500 kept', () => {
		const told = new Set(Array.from({ length: 600 }, (_, index) => `ask:${index}`));
		const next = step({ waiting: new Map(), told }, { alerts: [] }).told;

		expect(next.size).toBe(500);
		expect(next.has('ask:599')).toBe(true);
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
